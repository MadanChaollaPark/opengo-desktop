// Compile the production launcher into a hidden native test window. Use real
// process handles, pipes and jobs, but never open a browser or a game client.
#include "../../src/OpenGo.c"
#include <assert.h>

static void startAttempt(LPCWSTR mode) {
    assert(SetEnvironmentVariableW(L"OPENGO_FIXTURE", mode));
    handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
    assert(server && job && lifetime && output);
    assert(!address[0] && !IsWindowEnabled(openButton));
    HANDLE started = server;
    handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
    assert(started == server);
}

static void expectRetry(LPCWSTR reason) {
    WCHAR text[128];
    monitorServer();
    assert(!server && !job && !lifetime && !output && !address[0]);
    assert(IsWindowEnabled(openButton));
    GetWindowTextW(openButton, text, ARRAYSIZE(text));
    assert(!wcscmp(text, L"Retry server"));
    GetWindowTextW(statusLine, text, ARRAYSIZE(text));
    assert(wcsstr(text, reason));
    HDC dc = GetDC(statusLine);
    HGDIOBJ old = SelectObject(dc, (HFONT)SendMessageW(statusLine, WM_GETFONT, 0, 0));
    SIZE size;
    assert(GetTextExtentPoint32W(dc, text, (int)wcslen(text), &size));
    assert(size.cx <= 324); // Production status field is 334 pixels wide.
    SelectObject(dc, old);
    ReleaseDC(statusLine, dc);
    assert(logFile != INVALID_HANDLE_VALUE);
}

static void expectReady(void) {
    ULONGLONG until = GetTickCount64() + 10000;
    while (!address[0] && GetTickCount64() < until) {
        monitorServer();
        assert(server);
        Sleep(10);
    }
    assert(!wcscmp(address, L"http://127.0.0.1:17478/"));
    WCHAR text[64];
    GetWindowTextW(openButton, text, ARRAYSIZE(text));
    assert(!wcscmp(text, L"Open in browser") && IsWindowEnabled(openButton));
}

static void expectStartupFailure(LPCWSTR mode, LPCWSTR reason) {
    startAttempt(mode);
    assert(WaitForSingleObject(server, 10000) == WAIT_OBJECT_0);
    expectRetry(reason);
}

static void expectClosedOutput(LPCWSTR mode, LPCWSTR reason) {
    startAttempt(mode);
    ULONGLONG until = GetTickCount64() + 5000;
    while (server && GetTickCount64() < until) {
        monitorServer();
        Sleep(10);
    }
    expectRetry(reason);
}

static int closeLauncher(void) {
    handleMessage(mainWindow, WM_CLOSE, 0, 0);
    assert(!server && !IsWindow(mainWindow));
    MSG message;
    assert(PeekMessageW(&message, NULL, WM_QUIT, WM_QUIT, PM_REMOVE));
    assert(message.message == WM_QUIT);
    return (int)message.wParam;
}

static void checkProfileRecovery(void) {
    WCHAR profile[N], path[N];
    DWORD len = GetEnvironmentVariableW(L"OPENGO_TEST_STATE_DIR", profile, N);
    assert(len && len < N);
    HANDLE file = CreateFileW(profile, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    assert(file != INVALID_HANDLE_VALUE);
    CloseHandle(file);
    handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
    expectRetry(L"data folder");
    assert(!logFile);
    assert(MoveFileW(profile, L"blocked-profile.saved"));
    assert(CreateDirectoryW(profile, NULL));

    // Another copy owns this log. Retry must leave its diagnostics intact.
    join(path, profile, L"server.log");
    file = CreateFileW(path, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    assert(file != INVALID_HANDLE_VALUE);
    DWORD written;
    assert(WriteFile(file, "active", 6, &written, NULL) && written == 6);
    for (int i = 0; i < 2; ++i) {
        handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
        expectRetry(L"Log busy");
        assert(!logFile && GetFileSize(file, NULL) == 6);
    }
    CloseHandle(file);

    // A linked log must not truncate an unrelated document on startup.
    assert(CreateHardLinkW(L"saved-document", path, NULL));
    handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
    expectRetry(L"linked");
    assert(!logFile);
    assert(MoveFileW(path, L"linked-log.saved"));
    file = CreateFileW(path, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    assert(file != INVALID_HANDLE_VALUE);
    char oldLog[256];
    memset(oldLog, '#', sizeof(oldLog));
    assert(WriteFile(file, oldLog, sizeof(oldLog), &written, NULL) && written == sizeof(oldLog));
    CloseHandle(file);
}

static void checkIncompletePackage(void) {
    // The fixture runs in a fresh directory containing copies of both files.
    assert(MoveFileW(L"resources\\desktop-server.cjs", L"bootstrap.saved"));
    handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
    expectRetry(L"startup script");
    HANDLE empty = CreateFileW(L"resources\\desktop-server.cjs", GENERIC_WRITE, 0, NULL,
                               CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    assert(empty != INVALID_HANDLE_VALUE);
    CloseHandle(empty);
    handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
    expectRetry(L"startup script");
    assert(MoveFileExW(L"bootstrap.saved", L"resources\\desktop-server.cjs", MOVEFILE_REPLACE_EXISTING));

    assert(MoveFileW(L"runtime\\node.exe", L"node.saved"));
    handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
    expectRetry(L"Node.js");
    // A nonempty file can still fail CreateProcess. Exercise the cleanup path.
    assert(CopyFileW(L"resources\\desktop-server.cjs", L"runtime\\node.exe", TRUE));
    handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
    expectRetry(L"Node.js");
    assert(MoveFileExW(L"node.saved", L"runtime\\node.exe", MOVEFILE_REPLACE_EXISTING));
}

// Run as the child process to close the actual inherited Windows handle.
// A runtime may duplicate stdout internally and keep the pipe open.
static int closeOutput(void) {
    WCHAR mode[32];
    assert(GetEnvironmentVariableW(L"OPENGO_FIXTURE", mode, ARRAYSIZE(mode)));
    HANDLE writer = GetStdHandle(STD_OUTPUT_HANDLE);
    DWORD count;
    if (!wcscmp(mode, L"broken-busy")) {
        const char marker[] = "OPENGO_PORTS_BUSY 17471 17480\n";
        assert(WriteFile(writer, marker, sizeof(marker) - 1, &count, NULL));
    }
    assert(CloseHandle(writer));
    char byte;
    assert(!ReadFile(GetStdHandle(STD_INPUT_HANDLE), &byte, 1, &count, NULL));
    assert(GetLastError() == ERROR_BROKEN_PIPE);
    const char done[] = "Cleanup complete\n";
    assert(WriteFile(GetStdHandle(STD_ERROR_HANDLE), done, sizeof(done) - 1, &count, NULL));
    return !wcscmp(mode, L"broken-busy") ? 1 : 0;
}

int wmain(int argc, WCHAR **argv) {
    (void)argv;
    if (argc > 1) return closeOutput();
    testing = TRUE;
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
    mainWindow = CreateWindowW(L"STATIC", L"test", WS_POPUP, 0, 0, 320, 90,
                               NULL, NULL, GetModuleHandleW(NULL), NULL);
    assert(mainWindow);
    statusLine = control(L"EDIT", L"", ES_READONLY, 0, 0, 300, 0);
    openButton = control(L"BUTTON", L"Open in browser", 0, 0, 40, 150, OPEN);
    assert(statusLine && openButton);

    WCHAR shutdownMode[32];
    if (GetEnvironmentVariableW(L"OPENGO_SHUTDOWN_FIXTURE", shutdownMode, ARRAYSIZE(shutdownMode))) {
        startAttempt(shutdownMode);
        expectReady();
        return closeLauncher();
    }

    serverLine("OPENGO_READY http://127.0.0.1:17471/", FALSE);
    serverLine("OPENGO_READY http://127.0.0.1:+123/", TRUE);
    serverLine("OPENGO_READY http://127.0.0.1:0/", TRUE);
    serverLine("OPENGO_READY http://127.0.0.1:65536/", TRUE);
    serverLine("OPENGO_READY http://127.0.0.1:80/path", TRUE);
    assert(!address[0]);

    checkProfileRecovery();
    checkIncompletePackage();
    assert(logFile && logFile != INVALID_HANDLE_VALUE);
    startAttempt(L"fail");
    assert(WaitForSingleObject(server, 10000) == WAIT_OBJECT_0);
    // The child may also exit between the monitor's initial liveness check
    // and reading a buffered readiness line.
    readOutput(TRUE);
    assert(!address[0]);
    expectRetry(L"stopped");
    HANDLE originalLog = logFile;

    expectStartupFailure(L"busy", L"Ports 17471-17480 busy");
    expectStartupFailure(L"last", L"Port 65535 busy");
    expectStartupFailure(L"invalid", L"stopped");
    expectStartupFailure(L"missing", L"Missing server file");
    expectStartupFailure(L"module", L"Invalid server.js");
    expectStartupFailure(L"dependency", L"Invalid server dependency");
    expectStartupFailure(L"web", L"Damaged Studio files");
    expectStartupFailure(L"denied", L"Check permissions");
    expectStartupFailure(L"offline", L"127.0.0.1 unavailable");
    assert(MoveFileW(L"runtime\\node.exe", L"node.saved"));
    assert(CopyFileW(L"retry.exe", L"runtime\\node.exe", TRUE));
    expectClosedOutput(L"broken", L"output closed");
    expectClosedOutput(L"broken-busy", L"Ports 17471-17480 busy");
    assert(MoveFileExW(L"node.saved", L"runtime\\node.exe", MOVEFILE_REPLACE_EXISTING));

    startAttempt(L"hang");
    ULONGLONG until = GetTickCount64() + 10000;
    while (!lineUsed && GetTickCount64() < until) {
        monitorServer();
        Sleep(10);
    }
    assert(lineUsed > 0);
    deadline = 0;
    expectRetry(L"timed out");
    assert(logFile == originalLog);

    startAttempt(L"ready");
    expectReady();
    serverLine("OPENGO_MODULE_NOT_FOUND", TRUE);
    HANDLE running = server;
    handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
    assert(server == running && address[0]);
    assert(TerminateProcess(server, 7));
    assert(WaitForSingleObject(server, 10000) == WAIT_OBJECT_0);
    // Open can arrive from another launcher before the next monitor tick.
    handleMessage(mainWindow, WM_COMMAND, OPEN, 0);
    assert(!server && !address[0]);
    expectRetry(L"stopped");

    startAttempt(L"ready");
    expectReady();
    assert(logFile == originalLog);
    // Keep a separate reference so a forced job kill cannot look like a
    // clean shutdown when the launcher closes its own server handle.
    HANDLE exiting;
    assert(DuplicateHandle(GetCurrentProcess(), server, GetCurrentProcess(), &exiting,
                           0, FALSE, DUPLICATE_SAME_ACCESS));
    assert(closeLauncher() == 0);
    assert(WaitForSingleObject(exiting, 5000) == WAIT_OBJECT_0);
    DWORD exitCode;
    assert(GetExitCodeProcess(exiting, &exitCode) && exitCode == 0);
    CloseHandle(exiting);
    return 0;
}
