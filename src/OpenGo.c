// Windows desktop host. The local server owns the network and engine logic.
#include <stdlib.h>
#include <string.h>
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <commdlg.h>
#include <shlobj.h>
#include <strsafe.h>
#include <stdio.h>
#include <wchar.h>

enum { OPEN = 101, LOG, QUIT, FOX, WBADUK, N = 4096 };
static HWND mainWindow, statusLine, openButton;
static HANDLE server, lifetime, output, job, logFile;
static WCHAR stateDir[N], logPath[N], address[64], startupProblem[80];
static ULONGLONG deadline;
static size_t lineUsed;
static BOOL testing;
static const WCHAR className[] = L"OpenGoDesktopHost";

static _Noreturn void fatal(LPCWSTR message) {
    if (!testing) MessageBoxW(mainWindow, message, L"OpenGo", MB_OK | MB_ICONERROR);
    ExitProcess(1); // The job's last handle closes with us.
}

static void join(WCHAR *dest, LPCWSTR folder, LPCWSTR file) {
    if (FAILED(StringCchPrintfW(dest, N, L"%ls\\%ls", folder, file)))
        fatal(L"Move the extracted OpenGo folder to a shorter path.");
}

static void setPath(LPCWSTR key, LPCWSTR folder, LPCWSTR file) {
    WCHAR path[N];
    join(path, folder, file);
    if (!SetEnvironmentVariableW(key, path)) fatal(L"Could not configure the bundled engine.");
}

static void showRetry(LPCWSTR problem) {
    SetWindowTextW(statusLine, problem);
    SetWindowTextW(openButton, L"Retry server");
    EnableWindow(openButton, TRUE);
}

static BOOL hasContents(LPCWSTR path) {
    WIN32_FILE_ATTRIBUTE_DATA info;
    return GetFileAttributesExW(path, GetFileExInfoStandard, &info) &&
           !(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && (info.nFileSizeHigh || info.nFileSizeLow);
}

static void launchFailed(LPCWSTR problem, const char *detail) {
    DWORD written;
    WriteFile(logFile, detail, (DWORD)strlen(detail), &written, NULL);
    showRetry(problem);
}

static void launch(void) {
    lineUsed = 0;
    address[0] = 0;
    startupProblem[0] = 0;
    EnableWindow(openButton, FALSE);
    SetWindowTextW(openButton, L"Open in browser");
    SetWindowTextW(statusLine, L"Starting OpenGo...");
    WCHAR folder[N], node[N], script[N], command[2*N+16];
    DWORD len = GetModuleFileNameW(NULL, folder, N);
    if (!len || len >= N || !wcsrchr(folder, L'\\')) fatal(L"Could not find the OpenGo folder.");
    *wcsrchr(folder, L'\\') = 0;
    join(node, folder, L"runtime\\node.exe");
    join(script, folder, L"resources\\desktop-server.cjs");
    StringCchPrintfW(command, ARRAYSIZE(command), L"\"%ls\" \"%ls\"", node, script);

    if (testing) {
        len = GetEnvironmentVariableW(L"OPENGO_TEST_STATE_DIR", stateDir, N);
        if (!len || len >= N) fatal(L"No test directory.");
    } else {
        WCHAR local[MAX_PATH];
        if (FAILED(SHGetFolderPathW(NULL, CSIDL_LOCAL_APPDATA, NULL, SHGFP_TYPE_CURRENT, local)))
            fatal(L"Could not locate your local application data.");
        join(stateDir, local, L"OpenGo Desktop");
    }
    if (!CreateDirectoryW(stateDir, NULL)) {
        DWORD attrs = GetFileAttributesW(stateDir);
        if (attrs == INVALID_FILE_ATTRIBUTES || !(attrs & FILE_ATTRIBUTE_DIRECTORY)) {
            showRetry(L"Cannot open data folder. See Log folder.");
            return;
        }
    }
    if (!SetEnvironmentVariableW(L"OPENGO_STATE_DIR", stateDir)) fatal(L"Could not set the data folder.");
    // Verify CPU recovery from an unavailable primary without modifying the installation.
    WCHAR fallback[2];
    BOOL forceFallback = testing &&
        GetEnvironmentVariableW(L"OPENGO_TEST_FORCE_FALLBACK", fallback, ARRAYSIZE(fallback)) == 1 &&
        fallback[0] == L'1';
    if (forceFallback) setPath(L"OPENGO_KATAGO_EXECUTABLE", stateDir, L"missing-primary.exe");
    else setPath(L"OPENGO_KATAGO_EXECUTABLE", folder, L"runtime\\opencl\\katago.exe");
    setPath(L"OPENGO_KATAGO_FALLBACK", folder, L"runtime\\eigen\\katago.exe");
    setPath(L"OPENGO_KATAGO_MODEL", folder, L"resources\\model.bin.gz");
    SetEnvironmentVariableW(L"NODE_OPTIONS", NULL);
    SetEnvironmentVariableW(L"NODE_PATH", NULL);

    SECURITY_ATTRIBUTES sa = {sizeof(sa), NULL, TRUE};
    if (!logFile) {
        join(logPath, stateDir, L"server.log");
        // Validate the opened file before truncating it. CREATE_ALWAYS could
        // overwrite a document linked into the profile as server.log.
        logFile = CreateFileW(logPath, GENERIC_WRITE, FILE_SHARE_READ, &sa, OPEN_ALWAYS,
                              FILE_FLAG_OPEN_REPARSE_POINT, NULL);
        if (logFile == INVALID_HANDLE_VALUE) {
            DWORD error = GetLastError();
            logFile = NULL;
            showRetry(error == ERROR_SHARING_VIOLATION || error == ERROR_LOCK_VIOLATION
                      ? L"Log busy. Close other copies and retry."
                      : L"Cannot write server.log. Check permissions.");
            return;
        }
        BY_HANDLE_FILE_INFORMATION info;
        BOOL inspected = GetFileInformationByHandle(logFile, &info);
        BOOL linked = inspected && ((info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
                                    info.nNumberOfLinks != 1);
        if (!inspected || linked || !SetEndOfFile(logFile)) {
            CloseHandle(logFile);
            logFile = NULL;
            showRetry(linked ? L"Move linked server.log aside and retry."
                             : L"Cannot reset server.log. Check permissions.");
            return;
        }
    } else {
        const char separator[] = "\n--- Restarting local server ---\n";
        DWORD written;
        WriteFile(logFile, separator, sizeof(separator)-1, &written, NULL);
    }
    if (!hasContents(node)) {
        launchFailed(L"Missing Node.js. Extract the ZIP again.", "Missing or empty runtime\\node.exe.\n");
        return;
    }
    if (!hasContents(script)) {
        launchFailed(L"Missing startup script. Extract ZIP again.", "Missing or empty resources\\desktop-server.cjs.\n");
        return;
    }

    // Only the child pipe ends and stderr are inheritable. Close stdin to
    // request graceful exit. The job also covers engine startup and crashes.
    HANDLE input, writer;
    if (!CreatePipe(&input, &lifetime, &sa, 0) || !CreatePipe(&output, &writer, &sa, 0) ||
        !SetHandleInformation(lifetime, HANDLE_FLAG_INHERIT, 0) ||
        !SetHandleInformation(output, HANDLE_FLAG_INHERIT, 0)) fatal(L"Could not create the server pipes.");
    job = CreateJobObjectW(NULL, NULL);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!job || !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)))
        fatal(L"Could not create the server process group.");
    STARTUPINFOW startup = {0};
    startup.cb = sizeof(startup);
    startup.dwFlags = STARTF_USESTDHANDLES;
    startup.hStdInput = input;
    startup.hStdOutput = writer;
    startup.hStdError = logFile;
    PROCESS_INFORMATION child;
    BOOL started = CreateProcessW(node, command, NULL, NULL, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED,
                                  NULL, stateDir, &startup, &child);
    DWORD error = started ? 0 : GetLastError();
    CloseHandle(input);
    CloseHandle(writer);
    if (!started) {
        CloseHandle(lifetime);
        CloseHandle(output);
        CloseHandle(job);
        lifetime = output = job = NULL;
        char detail[128];
        StringCchPrintfA(detail, ARRAYSIZE(detail), "Cannot start runtime\\node.exe (Windows error %lu).\n", error);
        launchFailed(L"Cannot start Node.js. Check the log.", detail);
        return;
    }
    server = child.hProcess;
    if (!AssignProcessToJobObject(job, server) || ResumeThread(child.hThread) == (DWORD)-1) {
        TerminateProcess(server, 1);
        fatal(L"Could not start the local server process group.");
    }
    CloseHandle(child.hThread);
    deadline = GetTickCount64() + 30000;
    if (!SetTimer(mainWindow, 1, 200, NULL)) fatal(L"Could not monitor the local server.");
}

static void openBrowser(void) {
    if (address[0] && (INT_PTR)ShellExecuteW(mainWindow, L"open", address, NULL, NULL, SW_SHOWNORMAL) <= 32)
        MessageBoxW(mainWindow, L"Copy the address from OpenGo and paste it into a browser.",
                    L"Could not open the browser", MB_OK | MB_ICONINFORMATION);
}

// The bootstrap reports decimal ports without signs, whitespace or padding.
static const char *parsePort(const char *start, unsigned *port) {
    if (*start < '1' || *start > '9') return NULL;
    unsigned value = 0;
    do {
        value = value * 10 + (*start++ - '0');
        if (value > 65535) return NULL;
    } while (*start >= '0' && *start <= '9');
    *port = value;
    return start;
}

static BOOL serverRunning(void) {
    return server && WaitForSingleObject(server, 0) == WAIT_TIMEOUT;
}

static void serverLine(const char *line, BOOL acceptReady) {
    if (address[0] || startupProblem[0]) return;
    const char ready[] = "OPENGO_READY http://127.0.0.1:";
    const char busy[] = "OPENGO_PORTS_BUSY ";
    if (acceptReady && !strncmp(line, ready, sizeof(ready)-1)) {
        unsigned port;
        const char *end = parsePort(line + sizeof(ready)-1, &port);
        if (!end || strcmp(end, "/") || !serverRunning()) return;
        StringCchPrintfW(address, ARRAYSIZE(address), L"http://127.0.0.1:%u/", port);
        SetWindowTextW(statusLine, address);
        EnableWindow(openButton, TRUE);
        if (!testing) openBrowser();
    } else if (!strncmp(line, busy, sizeof(busy)-1)) {
        unsigned first, last;
        const char *end = parsePort(line + sizeof(busy)-1, &first);
        if (!end || *end != ' ') return;
        end = parsePort(end + 1, &last);
        if (!end || *end || first > last) return;
        if (first == last)
            StringCchPrintfW(startupProblem, ARRAYSIZE(startupProblem), L"Port %u busy. Free it and retry.", first);
        else
            StringCchPrintfW(startupProblem, ARRAYSIZE(startupProblem), L"Ports %u-%u busy. Free a port and retry.", first, last);
    } else if (!strcmp(line, "OPENGO_MODULE_NOT_FOUND")) {
        StringCchCopyW(startupProblem, ARRAYSIZE(startupProblem), L"Missing server file. Extract the ZIP again.");
    } else if (!strcmp(line, "OPENGO_INVALID_SERVER_MODULE")) {
        StringCchCopyW(startupProblem, ARRAYSIZE(startupProblem), L"Invalid server.js. Extract the ZIP again.");
    } else if (!strcmp(line, "OPENGO_INVALID_SERVER_DEPENDENCY")) {
        StringCchCopyW(startupProblem, ARRAYSIZE(startupProblem), L"Invalid server dependency. Extract the ZIP again.");
    } else if (!strcmp(line, "OPENGO_INVALID_WEB_ASSETS")) {
        StringCchCopyW(startupProblem, ARRAYSIZE(startupProblem), L"Damaged Studio files. Extract the ZIP again.");
    } else if (!strcmp(line, "OPENGO_LISTEN_DENIED")) {
        StringCchCopyW(startupProblem, ARRAYSIZE(startupProblem), L"Local server blocked. Check permissions.");
    } else if (!strcmp(line, "OPENGO_LOOPBACK_UNAVAILABLE")) {
        StringCchCopyW(startupProblem, ARRAYSIZE(startupProblem), L"127.0.0.1 unavailable. Check loopback.");
    }
}

static DWORD readOutput(BOOL acceptReady) {
    static char line[256];
    DWORD available, count, written, total = 0;
    char buffer[4096];
    // Give the message pump and shutdown deadline a turn even if the child
    // continuously fills the pipe.
    while (total < 256 * 1024 && PeekNamedPipe(output, NULL, 0, NULL, &available, NULL) && available &&
           ReadFile(output, buffer, min(available, sizeof(buffer)), &count, NULL) && count) {
        total += count;
        WriteFile(logFile, buffer, count, &written, NULL);
        if (address[0]) continue;
        for (DWORD i = 0; i < count; ++i) {
            if (buffer[i] != '\n') {
                if (lineUsed < sizeof(line)) line[lineUsed++] = buffer[i];
                continue;
            }
            if (lineUsed < sizeof(line) && !memchr(line, 0, lineUsed)) {
                if (lineUsed && line[lineUsed-1] == '\r') --lineUsed;
                line[lineUsed] = 0;
                serverLine(line, acceptReady);
            }
            lineUsed = 0;
        }
    }
    return total;
}

enum StopReason { USER_QUIT, SERVER_EXITED, STARTUP_TIMEOUT, STARTUP_OUTPUT_CLOSED };

static BOOL stopServer(enum StopReason reason) {
    if (!server) return TRUE;
    KillTimer(mainWindow, 1);
    if (reason == USER_QUIT && WaitForSingleObject(server, 0) == WAIT_OBJECT_0)
        reason = SERVER_EXITED;
    CloseHandle(lifetime);
    // A child writing its final diagnostics can block on a full stdout pipe.
    // Drain it while allowing the server's eight-second cleanup to finish.
    ULONGLONG until = GetTickCount64() + 9000;
    while (GetTickCount64() < until) {
        DWORD drained = readOutput(FALSE);
        if (WaitForSingleObject(server, drained ? 0 : 10) != WAIT_TIMEOUT) break;
    }
    // Read the result before closing the job. Killing the job can otherwise
    // make a forced shutdown look like an orderly server exit.
    DWORD code;
    BOOL exited = WaitForSingleObject(server, 0) == WAIT_OBJECT_0 && GetExitCodeProcess(server, &code);
    CloseHandle(job);
    // Drain diagnostics without reopening a browser for a server that exited.
    readOutput(FALSE);
    char diagnostic[128] = {0};
    if (reason == STARTUP_TIMEOUT)
        StringCchCopyA(diagnostic, ARRAYSIZE(diagnostic), "\nLocal server startup timed out.\n");
    else if (!exited)
        StringCchCopyA(diagnostic, ARRAYSIZE(diagnostic), "\nLocal server shutdown timed out.\n");
    else if (reason == STARTUP_OUTPUT_CLOSED && code == 0)
        StringCchCopyA(diagnostic, ARRAYSIZE(diagnostic), "\nLocal server output closed before readiness.\n");
    else if (reason == SERVER_EXITED || reason == STARTUP_OUTPUT_CLOSED)
        StringCchPrintfA(diagnostic, ARRAYSIZE(diagnostic), "\nLocal server exited unexpectedly with code %lu.\n", code);
    else if (code != 0)
        StringCchPrintfA(diagnostic, ARRAYSIZE(diagnostic), "\nLocal server exited with code %lu during shutdown.\n", code);
    if (diagnostic[0]) {
        DWORD written;
        WriteFile(logFile, diagnostic, (DWORD)strlen(diagnostic), &written, NULL);
    }
    CloseHandle(server);
    CloseHandle(output);
    server = lifetime = output = job = NULL;
    address[0] = 0;
    return reason == USER_QUIT && exited && code == 0;
}

static void monitorServer(void) {
    if (!server) return;
    enum StopReason reason = SERVER_EXITED;
    if (serverRunning()) {
        readOutput(TRUE);
        if (address[0]) return;
        // A live process with no stdout can never announce readiness.
        // Close stdin to give it a chance to release its resources.
        DWORD available;
        if (!PeekNamedPipe(output, NULL, 0, NULL, &available, NULL)) {
            if (serverRunning()) reason = STARTUP_OUTPUT_CLOSED;
        } else {
            if (GetTickCount64() < deadline) return;
            TerminateJobObject(job, 1);
            reason = STARTUP_TIMEOUT;
        }
    }
    // The final failure line may still be in the pipe after the process exits.
    stopServer(reason);
    LPCWSTR message = L"Local server stopped. Check the log.";
    if (reason == STARTUP_TIMEOUT) message = L"Startup timed out. Check the log.";
    if (reason == STARTUP_OUTPUT_CLOSED) message = L"Startup output closed. Check the log.";
    showRetry(startupProblem[0] ? startupProblem : message);
}

// The browser never supplies a program path. The user chooses a local
// installed client in the native dialog and confirms its full path.
static void chooseClient(BOOL fox) {
    WCHAR file[MAX_PATH] = {0}, folder[MAX_PATH] = {0};
    OPENFILENAMEW chooser = {0};
    chooser.lStructSize = sizeof(chooser);
    chooser.hwndOwner = mainWindow;
    chooser.lpstrFile = file;
    chooser.nMaxFile = ARRAYSIZE(file);
    chooser.lpstrFilter = L"Installed applications (*.exe)\0*.exe\0";
    chooser.lpstrTitle = fox ? L"Choose your installed Fox Weiqi client" : L"Choose your installed WBaduk client";
    if (SUCCEEDED(SHGetFolderPathW(NULL, CSIDL_PROGRAM_FILES, NULL, SHGFP_TYPE_CURRENT, folder)))
        chooser.lpstrInitialDir = folder;
    chooser.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_EXPLORER;
    if (!GetOpenFileNameW(&chooser)) return;
    const WCHAR *ext = wcsrchr(file, L'.');
    if (!ext || _wcsicmp(ext, L".exe") || file[1] != L':' || GetDriveTypeW((WCHAR[]){file[0],L':',L'\\',0}) != DRIVE_FIXED) {
        MessageBoxW(mainWindow, L"Choose the installed application on a local drive.", L"OpenGo", MB_OK);
        return;
    }
    WCHAR message[MAX_PATH+100];
    StringCchPrintfW(message, ARRAYSIZE(message), L"Open the installed %ls application?\n\n%ls",
                     fox ? L"Fox Weiqi" : L"WBaduk", file);
    if (MessageBoxW(mainWindow, message, L"OpenGo", MB_OKCANCEL | MB_DEFBUTTON2 | MB_ICONQUESTION) != IDOK) return;
    StringCchCopyW(folder, ARRAYSIZE(folder), file);
    WCHAR *slash = wcsrchr(folder, L'\\');
    if (!slash) return;
    *slash = 0;
    if ((INT_PTR)ShellExecuteW(mainWindow, L"open", file, NULL, folder, SW_SHOWNORMAL) <= 32)
        MessageBoxW(mainWindow, L"Could not start that application. Try the Start menu.", L"OpenGo", MB_OK | MB_ICONERROR);
}

static LRESULT CALLBACK handleMessage(HWND window, UINT msg, WPARAM w, LPARAM l) {
    switch (msg) {
        case WM_TIMER:
            monitorServer();
            if (testing && !server) ExitProcess(1);
            return 0;
        case WM_COMMAND:
            if (LOWORD(w) == OPEN) {
                if (!server) launch();
                else if (address[0]) {
                    // A click or second launch can beat the next timer tick.
                    if (!serverRunning()) monitorServer();
                    else if (!testing) openBrowser();
                }
            } else if (LOWORD(w) == LOG) {
                DWORD attrs = GetFileAttributesW(stateDir);
                if (attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY) &&
                    (INT_PTR)ShellExecuteW(window, L"open", stateDir, NULL, NULL, SW_SHOWNORMAL) > 32) return 0;
                if (!testing) {
                    WCHAR problem[N+256];
                    StringCchPrintfW(problem, ARRAYSIZE(problem),
                        L"OpenGo could not open its data folder.\n\n%ls\n\n"
                        L"Check that this location is a writable folder. If a file has the same name, move it and retry.", stateDir);
                    MessageBoxW(window, problem, L"OpenGo data folder", MB_OK | MB_ICONERROR);
                }
            } else if (!testing && (LOWORD(w) == FOX || LOWORD(w) == WBADUK)) chooseClient(LOWORD(w) == FOX);
            else if (LOWORD(w) == QUIT) SendMessageW(window, WM_CLOSE, 0, 0);
            return 0;
        case WM_CLOSE: {
            ShowWindow(window, SW_HIDE);
            BOOL clean = stopServer(USER_QUIT);
            if (logFile) CloseHandle(logFile);
            DestroyWindow(window);
            PostQuitMessage(clean ? 0 : 1);
            return 0;
        }
    }
    return DefWindowProcW(window, msg, w, l);
}

static HWND control(LPCWSTR type, LPCWSTR label, DWORD style, int x, int y, int width, int id) {
    HWND child = CreateWindowW(type, label, WS_CHILD | WS_VISIBLE | style, x, y, width, 30,
                               mainWindow, (HMENU)(INT_PTR)id, GetModuleHandleW(NULL), NULL);
    SendMessageW(child, WM_SETFONT, (WPARAM)GetStockObject(DEFAULT_GUI_FONT), TRUE);
    return child;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR args, int show) {
    (void)previous;
    (void)args;
    int argc = 0;
    LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    testing = argv && argc == 2 && !wcscmp(argv[1], L"--test");
    if (argv) LocalFree(argv);
    if (!testing) {
        HWND other = FindWindowW(className, L"OpenGo");
        if (other) {
            ShowWindow(other, SW_RESTORE);
            SetForegroundWindow(other);
            PostMessageW(other, WM_COMMAND, OPEN, 0);
            return 0;
        }
    }
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
    WNDCLASSW wc = {0};
    wc.lpfnWndProc = handleMessage;
    wc.hInstance = instance;
    wc.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(1));
    wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
    wc.hbrBackground = (HBRUSH)(COLOR_BTNFACE+1);
    wc.lpszClassName = testing ? L"OpenGoDesktopTest" : className;
    if (!RegisterClassW(&wc)) fatal(L"Could not register the launcher.");
    DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
    RECT r = {0, 0, 366, 180};
    AdjustWindowRect(&r, style, FALSE);
    mainWindow = CreateWindowW(wc.lpszClassName, L"OpenGo", style, CW_USEDEFAULT, CW_USEDEFAULT,
                               r.right-r.left, r.bottom-r.top, NULL, NULL, instance, NULL);
    if (!mainWindow) fatal(L"Could not open the launcher.");
    control(L"STATIC", L"Keep this window open while playing or reviewing.", 0, 16, 15, 335, 0);
    statusLine = control(L"EDIT", L"Starting OpenGo...", WS_TABSTOP | ES_READONLY | WS_BORDER, 16, 42, 334, 0);
    openButton = control(L"BUTTON", L"Open in browser", WS_TABSTOP | WS_DISABLED | BS_DEFPUSHBUTTON, 16, 90, 134, OPEN);
    control(L"BUTTON", L"Log folder", WS_TABSTOP, 158, 90, 100, LOG);
    control(L"BUTTON", L"Quit", WS_TABSTOP, 266, 90, 84, QUIT);
    control(L"STATIC", L"Installed clients", 0, 16, 140, 110, 0);
    control(L"BUTTON", L"Fox Weiqi...", WS_TABSTOP, 133, 130, 105, FOX);
    control(L"BUTTON", L"WBaduk...", WS_TABSTOP, 245, 130, 105, WBADUK);
    ShowWindow(mainWindow, testing ? SW_SHOWMINNOACTIVE : show);
    launch();
    if (testing && !server) return 1;
    MSG msg;
    int result;
    while ((result = GetMessageW(&msg, NULL, 0, 0)) > 0) {
        if (!IsDialogMessageW(mainWindow, &msg)) {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    return result == -1 ? 1 : (int)msg.wParam;
}
