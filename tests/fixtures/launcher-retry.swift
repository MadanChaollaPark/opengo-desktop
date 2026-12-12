// Record browser requests without contacting Launch Services.
struct NSWorkspace {
    static let shared = NSWorkspace()
    static var canOpen = true
    func open(_ url: URL) -> Bool {
        print(url.absoluteString)
        return Self.canOpen
    }
}

// Record every clipboard change without touching the user's pasteboard.
struct NSPasteboard {
    static let general = NSPasteboard()
    func clearContents() { print("clear clipboard") }
    func setString(_ value: String, forType type: AppKit.NSPasteboard.PasteboardType) -> Bool {
        precondition(type == .string)
        print("copy \(value)")
        return true
    }
}

// Exercise the launcher's modal choices without displaying UI.
struct TestApplication {
    var mainMenu: NSMenu?
    func activate(ignoringOtherApps: Bool) {}
    func reply(toApplicationShouldTerminate: Bool) {}
}
var NSApp = TestApplication()

final class NSAlert {
    static var response = NSApplication.ModalResponse.alertSecondButtonReturn
    var messageText = ""
    var informativeText = ""
    var alertStyle = AppKit.NSAlert.Style.warning
    var buttons: [String] = []
    func addButton(withTitle title: String) { buttons.append(title) }
    func runModal() -> NSApplication.ModalResponse {
        print("alert [\(buttons.joined(separator: ", "))]")
        return buttons.isEmpty ? .alertFirstButtonReturn : Self.response
    }
}

// Stop a real retry at resource lookup, before it can touch Application Support.
struct Bundle {
    static let main = Bundle()
    var resourceURL: URL? {
        print("retry")
        return nil
    }
    var bundleURL: URL { fatalError("unexpected helper lookup") }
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
        previous.executableURL = URL(fileURLWithPath: "/bin/sh")
        previous.arguments = ["-c", "exit \(EADDRINUSE)"]
        previous.environment = [:]
        server = previous
        try previous.run()
        previous.waitUntilExit()
        let stale = Data("OPENGO_READY http://127.0.0.1:17471/\n".utf8)
        // A queued read can run on either side of the termination callback.
        receive(stale, from: previous)
        serverExited(previous)
        receive(stale, from: previous)

        // Drive the deadline directly so a silent launch doesn't cost the test 30 seconds.
        let silent = try startSilentServer()
        startupDeadlineReached(silent)
        precondition(startupTimedOut)
        receive(stale, from: silent)
        precondition(address == nil)
        silent.waitUntilExit()
        precondition(silent.terminationStatus == SIGTERM)
        // Cancel leaves the launcher idle for a later manual restart.
        serverExited(silent)
        precondition(server == nil && !startupTimedOut)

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

        // Failed browser opens must leave the clipboard alone unless Copy is chosen.
        NSWorkspace.canOpen = false
        NSAlert.response = .alertSecondButtonReturn
        showOpenGo()
        NSAlert.response = .alertFirstButtonReturn
        showOpenGo()
        NSWorkspace.canOpen = true
        precondition(server === current && current.isRunning)

        print("quitting")
        quitting = true
        showOpenGo()

        // Also exercise an unexpected exit before serverExited runs on the main queue.
        quitting = false
        current.terminate()
        current.waitUntilExit()
        print("exited")
        showOpenGo()
        NSAlert.response = .alertFirstButtonReturn
        serverExited(current)
    }
}

let launcher = Launcher()
print(launcher.aboutAction())
try launcher.checkRetry()
