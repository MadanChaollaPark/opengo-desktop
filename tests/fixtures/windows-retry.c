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
    assert(logFile && logFile != INVALID_HANDLE_VALUE);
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

int wmain(void) {
    testing = TRUE;
    mainWindow = CreateWindowW(L"STATIC", L"test", WS_POPUP, 0, 0, 320, 90,
                               NULL, NULL, GetModuleHandleW(NULL), NULL);
    assert(mainWindow);
    statusLine = control(L"EDIT", L"", ES_READONLY, 0, 0, 300, 0);
    openButton = control(L"BUTTON", L"Open in browser", 0, 0, 40, 150, OPEN);
    assert(statusLine && openButton);

    startAttempt(L"fail");
    assert(WaitForSingleObject(server, 10000) == WAIT_OBJECT_0);
    expectRetry(L"stopped");
    HANDLE originalLog = logFile;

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
    assert(TerminateProcess(server, 7));
    assert(WaitForSingleObject(server, 10000) == WAIT_OBJECT_0);
    expectRetry(L"stopped");

    startAttempt(L"ready");
    expectReady();
    assert(logFile == originalLog);
    handleMessage(mainWindow, WM_CLOSE, 0, 0);
    assert(!server && !IsWindow(mainWindow));
    return 0;
}
