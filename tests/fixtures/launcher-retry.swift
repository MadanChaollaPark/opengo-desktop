// Record browser and Finder requests without contacting Launch Services.
struct NSWorkspace {
    static let shared = NSWorkspace()
    static var canOpen = true
    static var selections: [[URL]] = []
    func activateFileViewerSelecting(_ urls: [URL]) {
        Self.selections.append(urls)
    }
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
    var quitReplies = 0
    func activate(ignoringOtherApps: Bool) {}
    mutating func reply(toApplicationShouldTerminate allow: Bool) {
        if allow { quitReplies += 1 }
    }
}
var NSApp = TestApplication()

final class NSAlert {
    static var response = NSApplication.ModalResponse.alertSecondButtonReturn
    static var lastMessage = ""
    static var onPresentation: (() -> NSApplication.ModalResponse)?
    var messageText = ""
    var informativeText = ""
    var alertStyle = AppKit.NSAlert.Style.warning
    var buttons: [String] = []
    func addButton(withTitle title: String) { buttons.append(title) }
    func runModal() -> NSApplication.ModalResponse {
        Self.lastMessage = informativeText
        print("alert [\(buttons.joined(separator: ", "))]")
        let response = Self.onPresentation?() ?? Self.response
        return buttons.isEmpty ? .alertFirstButtonReturn : response
    }
}

// Normally stop at resource lookup. The launch failure test supplies an empty bundle.
struct Bundle {
    static let main = Bundle()
    static var testRoot: URL?
    var resourceURL: URL? {
        if let root = Self.testRoot { return root.appendingPathComponent("Contents/Resources") }
        print("retry")
        return nil
    }
    var bundleURL: URL { Self.testRoot! }
}

extension Launcher {
    private func waitForExitHandling(_ child: Process) {
        // Termination and stdout EOF are delivered separately on the main queue.
        while server === child {
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01))
        }
    }

    func checkServerExit(expectedStatus: Int32) {
        let files = FileManager.default
        let root = URL(fileURLWithPath: files.currentDirectoryPath, isDirectory: true)
        precondition(files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].path
            == root.appendingPathComponent("Library/Application Support").path)
        Bundle.testRoot = root
        startServer()
        guard let child = server else { preconditionFailure(NSAlert.lastMessage) }
        waitForExitHandling(child)
        precondition(child.terminationReason == .exit && child.terminationStatus == expectedStatus)
        if availableLog == nil {
            print(NSAlert.lastMessage)
        } else {
            print(NSAlert.lastMessage.prefix { $0 != "\n" })
        }
    }

    func checkBlockedDataFolder() throws {
        let files = FileManager.default
        let root = URL(fileURLWithPath: files.currentDirectoryPath, isDirectory: true)
        let support = root.appendingPathComponent("Library/Application Support")
        precondition(files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].path == support.path)
        Bundle.testRoot = root
        try files.createDirectory(at: support, withIntermediateDirectories: true)
        let blocker = support.appendingPathComponent("OpenGo Desktop")
        let linked = CommandLine.arguments.contains("--linked-folder")
        let noSearch = CommandLine.arguments.contains("--no-search")
        let readOnlyParent = CommandLine.arguments.contains("--read-only-parent")
        let target = root.appendingPathComponent("external")
        if readOnlyParent {
            try files.setAttributes([.posixPermissions: 0o555], ofItemAtPath: support.path)
        } else if linked {
            try files.createSymbolicLink(at: blocker, withDestinationURL: target)
        } else if noSearch {
            try files.createDirectory(at: blocker, withIntermediateDirectories: false)
            try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: blocker.path)
        } else {
            try Data("keep me".utf8).write(to: blocker)
        }

        let helper = root.appendingPathComponent("Contents/Helpers/node")
        try files.createDirectory(at: helper.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("#!/bin/sh\nexit 0\n".utf8).write(to: helper)
        try files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: helper.path)
        NSAlert.onPresentation = {
            precondition(self.server == nil && self.logFile == nil)
            print(NSAlert.lastMessage)
            NSAlert.onPresentation = nil
            // Simulate the user restoring access before Retry.
            if readOnlyParent {
                try! files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: support.path)
            } else if linked {
                try! files.createDirectory(at: target, withIntermediateDirectories: false)
            } else if noSearch {
                try! files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: blocker.path)
            } else {
                try! files.moveItem(at: blocker, to: root.appendingPathComponent("saved"))
            }
            return .alertFirstButtonReturn
        }
        startServer()
        guard let child = server else { return }
        clearServer()
        child.waitUntilExit()
        precondition(child.terminationStatus == 0)
        print("retried")
    }

    func checkLaunchRecovery() throws {
        let files = FileManager.default
        let root = URL(fileURLWithPath: files.currentDirectoryPath, isDirectory: true)
        precondition(files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].path
            == root.appendingPathComponent("Library/Application Support").path)
        Bundle.testRoot = root
        let helper = root.appendingPathComponent("Contents/Helpers/node")
        try files.createDirectory(at: helper.deletingLastPathComponent(), withIntermediateDirectories: true)

        // Restore a missing or damaged helper, then repair execute permission if needed.
        let replacement = Data("#!/bin/sh\nexit 0\n".utf8)
        NSAlert.onPresentation = {
            precondition(self.server == nil && self.logFile == nil)
            print(NSAlert.lastMessage.prefix { $0 != "\n" })
            if files.fileExists(atPath: helper.path) {
                NSAlert.onPresentation = nil
                if files.isExecutableFile(atPath: helper.path) {
                    try! files.moveItem(at: helper, to: root.appendingPathComponent("saved"))
                    try! replacement.write(to: helper)
                }
                try! files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: helper.path)
            } else {
                try! replacement.write(to: helper)
            }
            return .alertFirstButtonReturn
        }
        startServer()
        guard let child = server else { return }
        clearServer()
        child.waitUntilExit()
        precondition(child.terminationStatus == 0)
        print("retried")
    }

    func checkReplacedLogRetry() throws {
        let files = FileManager.default
        let root = URL(fileURLWithPath: files.currentDirectoryPath, isDirectory: true)
        let primary = root.appendingPathComponent("server.log")
        let fallback = root.appendingPathComponent("server-fallback.log")

        func attempt(_ detail: String) throws {
            try prepareServerDirectory(root)
            try logFile?.write(contentsOf: Data(detail.utf8))
            clearServer()
        }

        try attempt("first failure")
        let movedToFallback = CommandLine.arguments.contains("--move-to-fallback")
        try files.moveItem(at: primary, to: movedToFallback ? fallback : root.appendingPathComponent("saved"))
        try Data("unrelated".utf8).write(to: primary)
        if CommandLine.arguments.contains("--new-fallback") {
            if files.fileExists(atPath: fallback.path) {
                try files.moveItem(at: fallback, to: root.appendingPathComponent("old-fallback"))
            }
            try Data("unrelated fallback".utf8).write(to: fallback, options: .withoutOverwriting)
            try attempt("second failure")
            print(availableLog == nil ? "no log" : "log available")
            return
        }
        try attempt("second failure")
        precondition(availableLog == fallback)
        if movedToFallback { return }

        // Replacing both logs must not make the launcher forget the first replacement.
        try files.moveItem(at: fallback, to: root.appendingPathComponent("saved-fallback"))
        try Data("also unrelated".utf8).write(to: fallback)
        try attempt("third failure")
        precondition(availableLog == nil)

        // Once the fallback path is free, a retry can create a fresh file there.
        try files.moveItem(at: fallback, to: root.appendingPathComponent("replacement"))
        try attempt("fourth failure")
        precondition(availableLog == fallback)

        // Restoring the older fallback must still resume that file's history.
        try files.moveItem(at: fallback, to: root.appendingPathComponent("fresh"))
        try files.moveItem(at: root.appendingPathComponent("saved-fallback"), to: fallback)
        try attempt("fifth failure")
        precondition(availableLog == fallback)
    }

    func checkReopenDuringBrowserAlert() throws {
        let menu = makeMenu().items.first!.submenu!
        let open = menu.item(withTitle: "Open OpenGo")!
        let copy = menu.item(withTitle: "Copy Address")!
        let child = try startSilentServer()
        defer {
            let current = server
            clearServer()
            current?.waitUntilExit()
        }
        NSWorkspace.canOpen = false
        NSAlert.onPresentation = {
            NSAlert.onPresentation = nil
            print("during alert open \(self.validateMenuItem(open)) copy \(self.validateMenuItem(copy))")
            _ = self.applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: true)
            NSWorkspace.canOpen = true
            if CommandLine.arguments.contains("--replace-server") {
                // A replacement server can become ready before the old alert returns.
                self.clearServer()
                child.waitUntilExit()
                let next = try! self.startSilentServer()
                self.receive(Data("OPENGO_READY http://127.0.0.1:17473/\n".utf8), from: next)
            }
            return .alertFirstButtonReturn
        }
        receive(Data("OPENGO_READY http://127.0.0.1:17472/\n".utf8), from: child)
        print("after alert open \(validateMenuItem(open))")
        _ = applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: false)
    }

    func checkReopenDuringRetry() {
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        precondition(FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].path
            == root.appendingPathComponent("Library/Application Support").path)
        Bundle.testRoot = root
        let item = makeMenu().items.first!.submenu!.item(withTitle: "Open OpenGo")!
        NSAlert.onPresentation = {
            NSAlert.onPresentation = nil
            print("during alert \(self.validateMenuItem(item))")
            // Simulate a Dock reopen delivered by the alert's modal run loop.
            _ = self.applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: true)
            print("started during alert \(self.server != nil)")
            return .alertSecondButtonReturn
        }
        showOpenGo()
        if let child = server { waitForExitHandling(child) }
        print("after cancel \(validateMenuItem(item))")
        _ = applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: false)
        if let child = server { waitForExitHandling(child) }
    }

    func checkIdleLog() throws {
        let files = FileManager.default
        let root = URL(fileURLWithPath: files.currentDirectoryPath, isDirectory: true)
        let support = root.appendingPathComponent("Library/Application Support/OpenGo Desktop")
        precondition(files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].path
            == support.deletingLastPathComponent().path)
        Bundle.testRoot = root
        func failAndCancel() {
            showOpenGo()
            if let child = server { waitForExitHandling(child) }
            print(availableLog?.lastPathComponent ?? "no log")
        }
        failAndCancel()

        if CommandLine.arguments.contains("--link-idle-log") {
            try files.linkItem(at: support.appendingPathComponent("server.log"),
                to: root.appendingPathComponent("snapshot"))
            failAndCancel()
            return
        }

        // Another copy starts while this launcher is idle after Cancel.
        let other = Launcher()
        try other.prepareServerDirectory(support)
        try other.logFile?.write(contentsOf: Data("other server\n".utf8))
        print(other.availableLog?.lastPathComponent ?? "no log")
        failAndCancel()
        other.clearServer()
    }

    func checkConcurrentLogs() throws {
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        let second = Launcher()
        let third = Launcher()
        try prepareServerDirectory(root)
        try logFile?.write(contentsOf: Data("first server\n".utf8))
        try second.prepareServerDirectory(root)
        try second.logFile?.write(contentsOf: Data("second server\n".utf8))
        try third.prepareServerDirectory(root)
        print(availableLog?.lastPathComponent ?? "no log")
        print(second.availableLog?.lastPathComponent ?? "no log")
        print(third.availableLog?.lastPathComponent ?? "no log")

        // Retry can use the fallback again once the second server exits.
        third.clearServer()
        second.clearServer()
        try second.prepareServerDirectory(root)
        try second.logFile?.write(contentsOf: Data("second retry\n".utf8))
        try logFile?.write(contentsOf: Data("still running\n".utf8))
        second.clearServer()
        clearServer()
    }

    func checkLinkedLogs() throws {
        let files = FileManager.default
        let root = URL(fileURLWithPath: files.currentDirectoryPath, isDirectory: true)
        let saved = root.appendingPathComponent("saved")
        try Data("keep me".utf8).write(to: saved)
        try files.linkItem(at: saved, to: root.appendingPathComponent("server.log"))
        try prepareServerDirectory(root)
        try logFile?.write(contentsOf: Data("first failure".utf8))
        clearServer()

        // The fallback used on the first attempt now has another name too.
        guard let firstLog = availableLog else { preconditionFailure("Expected a fallback log") }
        try files.linkItem(at: firstLog, to: root.appendingPathComponent("snapshot"))
        try prepareServerDirectory(root)
        precondition(logFile == nil && currentLog == nil)
    }

    func checkBlockedLog() throws {
        let files = FileManager.default
        let root = URL(fileURLWithPath: files.currentDirectoryPath, isDirectory: true)
        precondition(files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].path
            == root.appendingPathComponent("Library/Application Support").path)
        let support = root.appendingPathComponent("Library/Application Support/OpenGo Desktop")
        let primary = support.appendingPathComponent("server.log")
        let fallback = support.appendingPathComponent("server-fallback.log")

        // Exercise Process.run and stderr redirection without starting Node or opening a port.
        let helper = root.appendingPathComponent("Contents/Helpers/node")
        try files.createDirectory(at: helper.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("#!/bin/sh\necho started >&2\nexit 7\n".utf8).write(to: helper)
        try files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: helper.path)
        Bundle.testRoot = root

        func launch(expecting log: URL?) {
            startServer()
            guard let child = server else { preconditionFailure(NSAlert.lastMessage) }
            child.waitUntilExit()
            precondition(child.terminationStatus == 7)
            waitForExitHandling(child)
            NSWorkspace.selections = []
            showServerLog()
            if let log {
                precondition(NSWorkspace.selections == [[log]])
                precondition(NSAlert.lastMessage.hasSuffix("Log: " + log.path))
            } else {
                precondition(NSWorkspace.selections.isEmpty && !NSAlert.lastMessage.contains("Log:"))
            }
        }

        // Block a path even when the test runner can write read-only files.
        func launchBlocking(_ path: URL, expecting log: URL?) throws {
            let saved = support.appendingPathComponent("saved.log")
            try files.moveItem(at: path, to: saved)
            try files.createDirectory(at: path, withIntermediateDirectories: false)
            launch(expecting: log)
            try files.removeItem(at: path)
            try files.moveItem(at: saved, to: path)
        }

        launch(expecting: primary)
        // Neither path is usable. Don't write through a link or advertise a stale log.
        try files.createSymbolicLink(at: fallback, withDestinationURL: helper)
        try launchBlocking(primary, expecting: nil)
        try files.removeItem(at: fallback)
        launch(expecting: primary) // Append after a launch without logging.

        try launchBlocking(primary, expecting: fallback)
        launch(expecting: fallback) // Keep using the fallback while it's writable.
        try launchBlocking(fallback, expecting: primary) // Append after switching logs.
    }

    func checkLaunchFailure() {
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        precondition(support.path == root.appendingPathComponent("Library/Application Support").path)
        Bundle.testRoot = root
        defer { Bundle.testRoot = nil }

        let item = makeMenu().items.first!.submenu!.item(withTitle: "Show Server Log in Finder")!
        precondition(item.target === self && item.action == #selector(showServerLog))
        precondition(!validateMenuItem(item))
        showServerLog()
        startServer() // No Contents/Helpers/node, so Process.run() throws.
        precondition(server == nil && logFile == nil)
        let log = support.appendingPathComponent("OpenGo Desktop/server.log")
        precondition(NSAlert.lastMessage.hasSuffix("\n\nLog: " + log.path))
        print(NSAlert.lastMessage.prefix { $0 != "\n" })
        precondition(validateMenuItem(item))
        showServerLog()
        precondition(NSWorkspace.selections == [[log]])
    }

    func checkRetryLog() throws {
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        let log = root.appendingPathComponent("server.log")
        try Data("previous session".utf8).write(to: log)
        let item = makeMenu().items.first!.submenu!.item(withTitle: "Show Server Log in Finder")!
        precondition(!validateMenuItem(item))
        for detail in ["first failure", "second failure", "server ready"] {
            try prepareServerDirectory(root)
            precondition(validateMenuItem(item))
            try logFile?.write(contentsOf: Data(detail.utf8))
            clearServer()
        }
        // A log can disappear between menu validation and the click.
        NSWorkspace.selections = []
        let moved = URL(fileURLWithPath: "moved.log")
        try FileManager.default.moveItem(at: log, to: moved)
        showServerLog()
        precondition(!validateMenuItem(item) && NSWorkspace.selections.isEmpty)
        try FileManager.default.moveItem(at: moved, to: log)
        precondition(validateMenuItem(item))
    }

    func checkReplacedLog() throws {
        let files = FileManager.default
        let log = URL(fileURLWithPath: "server.log")
        let moved = URL(fileURLWithPath: "moved.log")
        try openLog(at: log)
        let item = makeMenu().items.first!.submenu!.item(withTitle: "Show Server Log in Finder")!
        precondition(validateMenuItem(item))

        // Replace the file between menu validation and the click, while the server still writes.
        try files.moveItem(at: log, to: moved)
        try Data("unrelated".utf8).write(to: log)
        try logFile?.write(contentsOf: Data("server detail".utf8))
        showServerLog()
        print("enabled \(validateMenuItem(item)), selections \(NSWorkspace.selections.count)")
        clearServer()
        showError("Server stopped")
        print(NSAlert.lastMessage)

        try files.moveItem(at: log, to: URL(fileURLWithPath: "replacement"))
        // A symlink to the original still isn't the regular file Finder should select.
        try files.createSymbolicLink(at: log, withDestinationURL: moved)
        precondition(!validateMenuItem(item))
        try files.removeItem(at: log)
        try files.moveItem(at: moved, to: log)
        precondition(validateMenuItem(item))
        showServerLog()
        precondition(NSWorkspace.selections.last == [log])
    }

    func checkPartialDiagnostic() throws {
        try openLog(at: URL(fileURLWithPath: "partial.log"))
        let output = Pipe()
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/bin/sh")
        let width = Int(CommandLine.arguments.last ?? "")
        let diagnostic = width.map { "printf '%0\($0)d' 0" } ?? "printf 'Loading…'"
        // Pause the child until the launcher has processed the first stdout write.
        // This orders stderr relative to receive(), independent of pipe scheduling.
        let input = Pipe()
        child.standardInput = input
        let split = CommandLine.arguments.contains("--interleaved")
        let late = split || CommandLine.arguments.contains("--stderr-last")
        let stderr = "printf 'stderr detail' >&2"
        let resume = split ? "printf 'tail';" : ""
        child.arguments = ["-c", late
            ? "\(diagnostic); read ack; \(stderr); \(resume) exit 7"
            : "\(stderr); \(diagnostic); exit 7"]
        child.environment = [:]
        child.standardError = logFile
        child.standardOutput = output
        server = child
        try child.run()
        // Deliver stdout before the exit callback, without relying on queue timing.
        let reader = output.fileHandleForReading
        if late, let width {
            var remaining = width
            while remaining > 0 {
                let chunk = try reader.read(upToCount: min(4096, remaining))!
                receive(chunk, from: child)
                remaining -= chunk.count
            }
            try input.fileHandleForWriting.write(contentsOf: Data("ok\n".utf8))
            if split { receive(try reader.readToEnd()!, from: child) }
        } else {
            let detail = try reader.readToEnd()!
            receive(detail.dropLast(), from: child)
            receive(detail.suffix(1), from: child)
        }
        child.waitUntilExit()
        serverExited(child)
    }

    func checkLateDiagnostic() throws {
        try openLog(at: URL(fileURLWithPath: "late.log"))
        let output = Pipe()
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/bin/sh")
        child.arguments = ["-c", "printf 'Loading…\\nLast detail'; exit 7"]
        child.environment = [:]
        child.standardOutput = output
        server = child
        readyPipe = output
        try child.run()
        let data = try output.fileHandleForReading.readToEnd()!
        child.waitUntilExit()

        // Deliver termination between queued stdout reads, in the middle of the ellipsis.
        let split = Data("Loading…".utf8).count - 1
        receive(data.prefix(split), from: child)
        quitting = CommandLine.arguments.contains("--quit")
        serverExited(child)
        if CommandLine.arguments.contains("--quit-after-exit") {
            // Quit arrives while the exit handler is waiting for the rest of stdout.
            guard applicationShouldTerminate(NSApplication.shared) == .terminateLater else {
                print("quit immediately")
                return
            }
        }
        receive(data.dropFirst(split), from: child)
        if CommandLine.arguments.contains("--hold-output") {
            // A descendant keeping stdout open prevents the EOF notification.
            waitForExitHandling(child)
        } else {
            receive(Data(), from: child)
            precondition(server == nil)
        }
        if quitting { print("quit replies \(NSApp.quitReplies)") }
    }

    func checkTimeoutShutdown() {
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        Bundle.testRoot = root
        startServer()
        guard let child = server else { preconditionFailure(NSAlert.lastMessage) }
        // The helper prints a partial line once its signal and stdin handlers are installed.
        while startupOutput.isEmpty && child.isRunning {
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01))
        }
        stopUnreadyServer(child, reason: .timeout)
        waitForExitHandling(child)
        print("exit \(child.terminationStatus)")
    }

    func checkShutdownDiagnostics(quit: Bool) throws {
        try openLog(at: URL(fileURLWithPath: quit ? "quit.log" : "timeout.log"))
        let input = Pipe()
        let output = Pipe()
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/bin/sh")
        // Keep the child alive after SIGTERM so late readiness would otherwise open the browser.
        child.arguments = ["-c", """
            trap '' TERM
            printf 'Loading…\\nOPENGO_READY http://127.0.0.1:17472/\\nClosing'
            exec 1>&-
            read -r line
            """]
        child.environment = [:]
        child.standardInput = input
        child.standardOutput = output
        server = child
        try child.run()
        let data = try output.fileHandleForReading.readToEnd()!
        // Quit or the deadline can run between two queued reads, even mid-character.
        let split = Data("Loading…".utf8).count - 1
        receive(data.prefix(split), from: child)
        if quit {
            quitting = true
            stopServer(child)
        } else {
            stopUnreadyServer(child, reason: .timeout)
        }
        receive(data.dropFirst(split), from: child)
        precondition(startupFailure == (quit ? nil : .timeout) && child.isRunning && address == nil)
        copyAddress()
        try input.fileHandleForWriting.close()
        child.waitUntilExit()
        serverExited(child)
    }

    func checkExitDiagnostics() throws {
        // A normal exit and a signal can have the same terminationStatus.
        for (name, command) in [
            ("exit", "printf 'child detail' >&2; exit \(SIGTERM)"),
            ("signal", "kill -TERM $$"),
            ("quit", "kill -TERM $$"),
        ] {
            let log = URL(fileURLWithPath: "\(name).log")
            try openLog(at: log)
            let child = Process()
            child.executableURL = URL(fileURLWithPath: "/bin/sh")
            child.arguments = ["-c", command]
            child.environment = [:]
            child.standardError = logFile
            server = child
            try child.run()
            child.waitUntilExit()
            precondition(child.terminationStatus == SIGTERM)
            quitting = name == "quit"
            serverExited(child)
            precondition(server == nil && logFile == nil)
            if !quitting { print(NSAlert.lastMessage.prefix { $0 != "\n" }) }
        }
    }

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

    func checkOpenMenu() throws {
        let item = makeMenu().items.first!.submenu!.item(withTitle: "Open OpenGo")!
        func report(_ phase: String) {
            let enabled = validateMenuItem(item)
            print("\(phase) \(enabled) \(item.title)")
        }

        let silent = try startSilentServer()
        report("starting")
        stopUnreadyServer(silent, reason: .timeout)
        report("timeout")
        silent.waitUntilExit()
        serverExited(silent)
        report("cancelled")

        let child = try startSilentServer()
        report("restarting")
        receive(Data("OPENGO_READY http://127.0.0.1:17472/\n".utf8), from: child)
        report("ready")
        child.terminate()
        child.waitUntilExit()
        report("exited")
        clearServer()
    }

    func checkReadyLines() throws {
        let child = try startSilentServer()
        defer {
            clearServer()
            child.waitUntilExit()
        }
        try prepareServerDirectory(URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true))
        // Pipe reads can split a UTF-8 character or a CRLF pair.
        let detail = Data("Starting…".utf8)
        receive(detail.dropLast(), from: child)
        receive(detail.suffix(1) + Data("\r".utf8), from: child)
        let ending = CommandLine.arguments.contains("--crlf") ? "\r\n" : "\n"
        receive(Data("\nOPENGO_READY http://127.0.0.1:17472/\(ending)".utf8), from: child)
        copyAddress()
    }

    func checkLongDiagnostic() throws {
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        try prepareServerDirectory(root)
        let child = try startSilentServer()
        let chunk = Data(repeating: 0x78, count: 4096)
        var peak = 0
        for _ in 0..<64 {
            receive(chunk, from: child)
            peak = max(peak, startupOutput.count)
        }
        print(peak)
        // Even at the start of a read, this announcement is part of the diagnostic.
        receive(Data("OPENGO_READY http://127.0.0.1:17471/\nOPENGO_RE".utf8), from: child)
        // A modal browser alert may deliver another read before showOpenGo returns.
        NSWorkspace.canOpen = false
        NSAlert.onPresentation = {
            self.receive(Data("finished\n".utf8), from: child)
            return .alertSecondButtonReturn
        }
        receive(Data("ADY http://127.0.0.1:17472/\nSetup ".utf8), from: child)
        NSAlert.onPresentation = nil
        NSWorkspace.canOpen = true
        copyAddress()

        // A wrap inside a four-byte character must preserve the complete scalar.
        receive(Data(repeating: 0x7A, count: 65534) + Data("🙂 done\r\n".utf8), from: child)

        // An unfinished diagnostic must not consume the next server's first line.
        receive(Data(repeating: 0x79, count: 128 * 1024), from: child)
        clearServer()
        child.waitUntilExit()
        let next = try startSilentServer()
        receive(Data("OPENGO_READY http://127.0.0.1:17473/\n".utf8), from: next)
        clearServer()
        next.waitUntilExit()
    }

    func checkReadyAddress() throws {
        let child = try startSilentServer()
        defer {
            clearServer()
            child.waitUntilExit()
        }
        // A malformed announcement must not claim the browser or Copy Address.
        for endpoint in [
            "http://127.0.0.1:0/", "http://127.0.0.1:65536/",
            "http://127.0.0.1:17471/extra", "http://127.0.0.1:17471/?debug",
            "https://127.0.0.1:17471/", "http://127.0.0.2:17471/",
        ] {
            receive(Data("OPENGO_READY \(endpoint)\n".utf8), from: child)
            copyAddress()
        }
        receive(Data("OPENGO_READY http://127.0.0.1:65535/\n".utf8), from: child)
        copyAddress()
    }

    func checkRetry() throws {
        let menu = makeMenu().items.first!.submenu!
        let copy = menu.item(withTitle: "Copy Address")!
        precondition(copy.target === self && copy.action == #selector(copyAddress))
        precondition(validateMenuItem(menu.item(withTitle: "Open OpenGo")!))
        precondition(!validateMenuItem(copy))
        copyAddress()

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
        precondition(NSAlert.lastMessage.contains("All local ports"))
        precondition(!NSAlert.lastMessage.contains("listed in the log"))
        receive(stale, from: previous)

        // Drive the deadline directly so a silent launch doesn't cost the test 30 seconds.
        let silent = try startSilentServer()
        receive(Data("OPENGO_READY http://127.0.0.1:0/\n".utf8), from: silent)
        stopUnreadyServer(silent, reason: .timeout)
        precondition(startupFailure == .timeout)
        receive(stale, from: silent)
        precondition(address == nil)
        silent.waitUntilExit()
        precondition(silent.terminationStatus == SIGTERM)
        // Cancel leaves the launcher idle for a later manual restart.
        serverExited(silent)
        precondition(NSAlert.lastMessage.contains("did not respond within 30 seconds"))
        precondition(server == nil && startupFailure == nil)

        let current = try startSilentServer()
        defer { clearServer() }

        // Old output must neither win readiness nor corrupt a split line.
        stopUnreadyServer(silent, reason: .timeout)
        receive(stale, from: previous)
        receive(Data("OPENGO_RE".utf8), from: current)
        receive(Data("late fragment".utf8), from: previous)
        precondition(!validateMenuItem(copy))
        copyAddress()
        receive(Data("ADY http://127.0.0.1:17472/\n".utf8), from: current)
        stopUnreadyServer(current, reason: .timeout)
        precondition(startupFailure == nil && current.isRunning)

        // A menu or Dock reopen should work until Quit begins.
        print("reopen")
        showOpenGo()

        // Copy the actual fallback URL without opening another browser tab.
        precondition(validateMenuItem(copy))
        copyAddress()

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
        precondition(!validateMenuItem(menu.item(withTitle: "Open OpenGo")!))
        precondition(!validateMenuItem(copy))
        copyAddress()

        // Also exercise an unexpected exit before serverExited runs on the main queue.
        quitting = false
        current.terminate()
        current.waitUntilExit()
        print("exited")
        showOpenGo()
        precondition(!validateMenuItem(copy))
        copyAddress()
        NSAlert.response = .alertFirstButtonReturn
        serverExited(current)
    }
}

if CommandLine.arguments.contains("--late-diagnostic") {
    let launcher = Launcher()
    try launcher.checkLateDiagnostic()
    exit(0)
}

if CommandLine.arguments.contains("--closed-output") {
    Launcher().checkServerExit(expectedStatus: 0)
    exit(0)
}

if CommandLine.arguments.contains("--ports-busy") {
    Launcher().checkServerExit(expectedStatus: EADDRINUSE)
    exit(0)
}

if CommandLine.arguments.contains("--timeout-shutdown") {
    Launcher().checkTimeoutShutdown()
    exit(0)
}

if CommandLine.arguments.contains("--timeout-diagnostics") || CommandLine.arguments.contains("--quit-diagnostics") {
    try Launcher().checkShutdownDiagnostics(quit: CommandLine.arguments.contains("--quit-diagnostics"))
    exit(0)
}

if CommandLine.arguments.contains("--replaced-log") {
    try Launcher().checkReplacedLog()
    exit(0)
}

if CommandLine.arguments.contains("--partial-diagnostic") {
    try Launcher().checkPartialDiagnostic()
    exit(0)
}

if CommandLine.arguments.contains("--open-menu") {
    try Launcher().checkOpenMenu()
    exit(0)
}

if CommandLine.arguments.contains("--ready-lines") {
    try Launcher().checkReadyLines()
    exit(0)
}

if CommandLine.arguments.contains("--long-diagnostic") {
    try Launcher().checkLongDiagnostic()
    exit(0)
}

if CommandLine.arguments.contains("--ready-address") {
    try Launcher().checkReadyAddress()
    exit(0)
}

if CommandLine.arguments.contains("--server-script-failure") {
    Launcher().checkServerExit(expectedStatus: 1)
    exit(0)
}

if CommandLine.arguments.contains("--listen-denied") {
    Launcher().checkServerExit(expectedStatus: EACCES)
    exit(0)
}

if CommandLine.arguments.contains("--loopback-unavailable") {
    let launcher = Launcher()
    launcher.checkServerExit(expectedStatus: EADDRNOTAVAIL)
    exit(0)
}

if CommandLine.arguments.contains("--blocked-data-folder") {
    try Launcher().checkBlockedDataFolder()
    exit(0)
}

if CommandLine.arguments.contains("--retry-launch") {
    try Launcher().checkLaunchRecovery()
    exit(0)
}

if CommandLine.arguments.contains("--replaced-log-retry") {
    try Launcher().checkReplacedLogRetry()
    exit(0)
}

if CommandLine.arguments.contains("--reopen-during-browser-alert") {
    try Launcher().checkReopenDuringBrowserAlert()
    exit(0)
}

if CommandLine.arguments.contains("--reopen-during-retry") {
    Launcher().checkReopenDuringRetry()
    exit(0)
}

if CommandLine.arguments.contains("--idle-log") {
    try Launcher().checkIdleLog()
    exit(0)
}

if CommandLine.arguments.contains("--concurrent-logs") {
    try Launcher().checkConcurrentLogs()
    exit(0)
}

if CommandLine.arguments.contains("--linked-logs") {
    try Launcher().checkLinkedLogs()
    exit(0)
}

if CommandLine.arguments.contains("--blocked-log") {
    try Launcher().checkBlockedLog()
    exit(0)
}

let launcher = Launcher()
print(launcher.aboutAction())
Launcher().checkLaunchFailure()
try Launcher().checkRetryLog()
let diagnostics = Launcher()
try diagnostics.checkExitDiagnostics()
try launcher.checkRetry()
