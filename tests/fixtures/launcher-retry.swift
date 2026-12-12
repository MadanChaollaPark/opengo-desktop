// Record browser requests without contacting Launch Services.
struct NSWorkspace {
    static let shared = NSWorkspace()
    func open(_ url: URL) -> Bool {
        print(url.absoluteString)
        return true
    }
}

extension Launcher {
    func aboutAction() -> String {
        let menu = makeMenu().items.first?.submenu
        guard let action = menu?.item(withTitle: "About OpenGo")?.action else { return "missing" }
        return NSStringFromSelector(action)
    }

    private func startSilentServer() throws -> Process {
        let child = Process()
        let input = Pipe()
        child.executableURL = URL(fileURLWithPath: "/bin/cat")
        child.environment = [:]
        child.standardInput = input
        lifetimePipe = input
        server = child
        try child.run()
        return child
    }

    func checkRetry() throws {
        let previous = Process()
        previous.executableURL = URL(fileURLWithPath: "/usr/bin/true")
        previous.environment = [:]
        server = previous
        try previous.run()
        previous.waitUntilExit()
        let stale = Data("OPENGO_READY http://127.0.0.1:17471/\n".utf8)
        // A queued read can run on either side of the termination callback.
        receive(stale, from: previous)
        clearServer()
        receive(stale, from: previous)

        // Drive the deadline directly so a silent launch doesn't cost the test 30 seconds.
        let silent = try startSilentServer()
        startupDeadlineReached(silent)
        precondition(startupTimedOut)
        receive(stale, from: silent)
        precondition(address == nil)
        silent.waitUntilExit()
        precondition(silent.terminationStatus == SIGTERM)
        clearServer()

        let current = try startSilentServer()
        defer { clearServer() }

        // Old output must neither win readiness nor corrupt a split line.
        startupDeadlineReached(silent)
        receive(stale, from: previous)
        receive(Data("OPENGO_RE".utf8), from: current)
        receive(Data("late fragment".utf8), from: previous)
        receive(Data("ADY http://127.0.0.1:17472/\n".utf8), from: current)
        startupDeadlineReached(current)
        precondition(!startupTimedOut && current.isRunning)

        // A menu or Dock reopen should work until Quit begins.
        print("reopen")
        showOpenGo()
        print("quitting")
        quitting = true
        showOpenGo()

        // Also exercise an unexpected exit before serverExited runs on the main queue.
        quitting = false
        current.terminate()
        current.waitUntilExit()
        print("exited")
        showOpenGo()
    }
}

let launcher = Launcher()
print(launcher.aboutAction())
try launcher.checkRetry()
