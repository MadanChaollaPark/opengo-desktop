import AppKit
import Darwin

final class Launcher: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    private static let openTitle = "Open OpenGo"
    private static let startupTimeout = 30
    private static let exitGrace = DispatchTimeInterval.milliseconds(250)
    private static let maxBufferedLine = 64 * 1024
    private static let serverModuleProblems = [
        "OPENGO_MODULE_NOT_FOUND": "OpenGo couldn’t find a file required by its bundled server.",
        "OPENGO_INVALID_SERVER_MODULE": "The bundled server file server.js is incomplete or incompatible.",
        "OPENGO_INVALID_SERVER_DEPENDENCY": "A file required by the bundled server is incomplete or incompatible.",
        "OPENGO_INVALID_WEB_ASSETS": "The Studio files are missing or damaged."
    ]
    private enum StartupFailure { case timeout, outputClosed }

    private var server: Process?
    private var lifetimePipe: Pipe?
    private var readyPipe: Pipe?
    private var logFile: FileHandle?
    private var idleLog: FileHandle?
    private var startupOutput = Data()
    private var streamingDiagnostic = false
    private var address: URL?
    private var busyPorts: ClosedRange<UInt16>?
    private var serverModuleProblem: String?
    private var startupFailure: StartupFailure?
    private var awaitingRetry = false
    private var openingBrowserFor: Process?
    private var quitting = false

    private struct LogIdentity: Hashable {
        let device: dev_t
        let inode: ino_t

        init(_ info: stat) {
            device = info.st_dev
            inode = info.st_ino
        }
    }

    private var currentLog: (url: URL, identity: LogIdentity)?
    private var initialLogs: [URL: LogIdentity]?
    private var lastLogPath: URL?
    private var sessionLogFiles: Set<LogIdentity> = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = makeMenu()
        startServer()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        showOpenGo()
        return false
    }

    private var liveAddress: URL? {
        // The child can exit before its cleanup runs on the main queue.
        guard !quitting, server?.isRunning == true else { return nil }
        return address
    }

    private var openInProgress: Bool {
        awaitingRetry || (server != nil && openingBrowserFor === server)
    }

    @objc private func showOpenGo() {
        guard !openInProgress else { return }
        if let address = liveAddress, let server {
            // A Dock reopen can arrive during the browser alert. A replacement
            // server must still be able to open its own address on readiness.
            openingBrowserFor = server
            defer { openingBrowserFor = nil }
            if !NSWorkspace.shared.open(address) {
                let message = "OpenGo is running, but macOS could not open the browser. " +
                    "Copy this address and paste it into your browser.\n\n\(address.absoluteString)"
                if showError(message, actionTitle: "Copy Address"), self.server === server {
                    copyAddress()
                }
            }
        } else if !quitting && server == nil {
            startServer()
        }
    }

    @objc private func copyAddress() {
        guard let address = liveAddress else { return }
        let clipboard = NSPasteboard.general
        clipboard.clearContents()
        if !clipboard.setString(address.absoluteString, forType: .string) {
            showError("Could not copy the address. Enter it in your browser manually.\n\n\(address.absoluteString)")
        }
    }

    private var availableLog: URL? {
        // A replacement can take the log's name even after the server exits.
        var info = stat()
        guard let log = currentLog, lstat(log.url.path, &info) == 0,
            info.st_mode & S_IFMT == S_IFREG, LogIdentity(info) == log.identity else { return nil }
        return log.url
    }

    @objc private func showServerLog() {
        guard let log = availableLog else { return }
        NSWorkspace.shared.activateFileViewerSelecting([log])
    }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        switch menuItem.action {
        case #selector(showOpenGo):
            // After Cancel, Open starts a new server. Otherwise it needs a live address.
            if !quitting && (server == nil || liveAddress != nil) {
                menuItem.title = Self.openTitle
                return !openInProgress
            }
            let starting = !quitting && startupFailure == nil && server?.isRunning == true
            menuItem.title = starting ? "Starting Local Server…" : "Stopping Local Server…"
            return false
        case #selector(copyAddress): return liveAddress != nil
        case #selector(showServerLog): return availableLog != nil
        default: return true
        }
    }

    private func makeMenu() -> NSMenu {
        let bar = NSMenu()
        let app = NSMenuItem()
        bar.addItem(app)
        let menu = NSMenu(title: "OpenGo")
        menu.addItem(withTitle: "About OpenGo",
            action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        menu.addItem(.separator())
        let show = NSMenuItem(title: Self.openTitle, action: #selector(showOpenGo), keyEquivalent: "o")
        show.target = self
        menu.addItem(show)
        let copy = NSMenuItem(title: "Copy Address", action: #selector(copyAddress), keyEquivalent: "")
        copy.target = self
        menu.addItem(copy)
        let log = NSMenuItem(title: "Show Server Log in Finder", action: #selector(showServerLog), keyEquivalent: "")
        log.target = self
        menu.addItem(log)
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit OpenGo", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        app.submenu = menu
        return bar
    }

    private func prepareServerDirectory(_ support: URL) throws {
        let primary = support.appendingPathComponent("server.log")
        let fallback = support.appendingPathComponent("server-fallback.log")
        // Keep retries together even if the preferred path becomes available again.
        let candidates = lastLogPath == fallback ? [fallback, primary] : [primary, fallback]
        // Snapshot both paths once, even if the directory is blocked or the fallback
        // isn't needed until a later attempt. A file appearing on Retry isn't an old log.
        if initialLogs == nil {
            initialLogs = [:]
            for log in candidates {
                var info = stat()
                if lstat(log.path, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1 {
                    initialLogs?[log] = LogIdentity(info)
                }
            }
        }
        try FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        defer {
            // Release the previous lock if this attempt switched logs or couldn't log.
            if idleLog !== logFile { try? idleLog?.close() }
            idleLog = nil
        }
        for log in candidates {
            if let attributes = try? FileManager.default.attributesOfItem(atPath: log.path),
                attributes[.type] as? FileAttributeType != .typeRegular { continue }
            do {
                try openLog(at: log)
                return
            } catch {
                continue
            }
        }
        // Missing diagnostics shouldn't prevent a working server from starting.
        currentLog = nil
        logFile = nil
    }

    private func acquireLog(at log: URL) throws -> (file: FileHandle, created: Bool) {
        // Reuse our own lock without giving a competing launcher a chance to
        // truncate the log. It may have moved between the two candidate paths.
        var info = stat()
        if let file = idleLog, lstat(log.path, &info) == 0,
            info.st_mode & S_IFMT == S_IFREG, LogIdentity(info) == currentLog?.identity {
            guard access(log.path, W_OK) == 0 else { throw CocoaError(.fileWriteNoPermission) }
            return (file, false)
        }
        // Skip a log held by another running copy before truncating or appending.
        // O_NONBLOCK lets the launcher try the fallback immediately.
        let flags = O_WRONLY | O_NOFOLLOW | O_EXLOCK | O_NONBLOCK | O_CLOEXEC
        var fd = Darwin.open(log.path, flags)
        let missing = fd < 0 && errno == ENOENT
        if missing {
            // Only treat a missing log as fresh if we created it ourselves.
            fd = Darwin.open(log.path, flags | O_CREAT | O_EXCL, 0o600)
        }
        guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
        return (FileHandle(fileDescriptor: fd, closeOnDealloc: true), missing)
    }

    private func openLog(at log: URL) throws {
        let (file, created) = try acquireLog(at: log)
        // Check the opened file before truncating or appending. A regular log can
        // be a hard link to another file, even if the path looked safe earlier.
        var info = stat()
        guard fstat(file.fileDescriptor, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1 else {
            throw CocoaError(.fileWriteUnknown)
        }
        let identity = LogIdentity(info)
        // A session log may have moved between the primary and fallback paths.
        if !created && sessionLogFiles.contains(identity) {
            try file.seekToEnd()
            try file.write(contentsOf: Data("\n--- Restarting local server ---\n".utf8))
        } else if !created {
            guard initialLogs?[log] == identity else { throw CocoaError(.fileWriteUnknown) }
            try file.truncate(atOffset: 0)
        }
        logFile = file
        currentLog = (log, identity)
        sessionLogFiles.insert(identity)
        lastLogPath = log
    }

    private func invalidExecutable(at helper: URL, error: Error) -> Bool {
        // A searchable directory also passes isExecutableFile. Follow links as Process.run does.
        var info = stat()
        guard stat(helper.path, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
            FileManager.default.isExecutableFile(atPath: helper.path) else { return true }
        // Execute permission alone doesn't mean macOS can load the binary.
        guard let failure = error as? POSIXError else { return false }
        return [.ENOEXEC, .EBADEXEC, .EBADARCH, .EBADMACHO].contains(failure.code)
    }

    private func startServer() {
        let files = FileManager.default
        let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("OpenGo Desktop", isDirectory: true)
        // Process.run() can throw on every attempt. Retry without recursing.
        while !quitting && server == nil {
            do {
                try launchServer(in: support)
                return
            } catch {
                var message = "The local server could not start. \(error.localizedDescription)"
                // Process.run needs search permission to enter its working directory.
                var info = stat()
                if stat(support.path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR,
                    access(support.path, X_OK) != 0 {
                    message = "OpenGo can’t enter its data folder. " +
                        "Check that you have permission to open this folder, then choose Retry.\n\n\(support.path)"
                } else if server == nil, let attributes = try? files.attributesOfItem(atPath: support.path) {
                    switch attributes[.type] as? FileAttributeType {
                    case .typeRegular:
                        message = "OpenGo can’t create its data folder because a file already exists at this location. " +
                            "Move or rename the file, then choose Retry.\n\n\(support.path)"
                    case .typeSymbolicLink:
                        message = "OpenGo can’t reach its data folder through this symbolic link. " +
                            "Reconnect the drive or check that the link points to an accessible folder, " +
                            "then choose Retry.\n\n\(support.path)"
                    default:
                        break
                    }
                } else if server == nil, (error as? CocoaError)?.code == .fileWriteNoPermission {
                    message = "OpenGo can’t create its data folder. " +
                        "Check that you have permission to create folders in Application Support, " +
                        "then choose Retry.\n\n\(support.path)"
                } else if let helper = server?.executableURL, invalidExecutable(at: helper, error: error) {
                    message += " OpenGo’s bundled Node.js helper is missing or cannot run. " +
                        "Reinstall OpenGo from the disk image."
                }
                try? logFile?.write(contentsOf: Data((message + "\n").utf8))
                clearServer(keepLogLocked: true)
                guard offerRetry(message) else { return }
            }
        }
    }

    private func launchServer(in support: URL) throws {
        guard let resources = Bundle.main.resourceURL else {
            showError("The app bundle is missing its resources.")
            return
        }
        try prepareServerDirectory(support)

        let helpers = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers", isDirectory: true)
        let process = Process()
        process.executableURL = helpers.appendingPathComponent("node")
        process.arguments = [resources.appendingPathComponent("desktop-server.cjs").path]
        process.currentDirectoryURL = support
        var environment = ProcessInfo.processInfo.environment.filter {
            !$0.key.hasPrefix("DYLD_") && !$0.key.hasPrefix("NODE_")
        }
        environment["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
        environment["OPENGO_STATE_DIR"] = support.path
        environment["OPENGO_KATAGO_EXECUTABLE"] = helpers.appendingPathComponent("katago").path
        environment["OPENGO_KATAGO_FALLBACK"] = helpers.appendingPathComponent("katago-cpu").path
        environment["OPENGO_KATAGO_MODEL"] = resources.appendingPathComponent("model.bin.gz").path
        process.environment = environment

        let ready = Pipe()
        let lifetime = Pipe()
        process.standardOutput = ready
        process.standardError = logFile ?? FileHandle.nullDevice
        process.standardInput = lifetime
        readyPipe = ready
        lifetimePipe = lifetime
        server = process

        ready.fileHandleForReading.readabilityHandler = { [weak self, weak process] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil }
            if let process {
                DispatchQueue.main.async { self?.receive(data, from: process) }
            }
        }
        process.terminationHandler = { [weak self] child in
            DispatchQueue.main.async { self?.serverExited(child) }
        }
        try process.run()
        // Readiness precedes KataGo setup, so model downloads have no deadline here.
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(Self.startupTimeout)) { [weak self, weak process] in
            if let process { self?.stopUnreadyServer(process, reason: .timeout) }
        }
    }

    private func stopUnreadyServer(_ process: Process, reason: StartupFailure) {
        guard server === process, address == nil, startupFailure == nil, !quitting, process.isRunning else { return }
        startupFailure = reason
        stopServer(process)
    }

    private func receive(_ data: Data, from process: Process) {
        // Reads queued before clearServer() can arrive after a retry.
        guard server === process else { return }
        if data.isEmpty {
            // EOF follows all queued reads, but can arrive on either side of termination.
            readyPipe = nil
            if !process.isRunning {
                serverExited(process)
            } else if !quitting && address == nil && startupFailure == nil {
                // No readiness line can follow EOF. Give a child that's already exiting
                // time to report its own failure (such as exhausted fallback ports).
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.exitGrace) { [weak self, weak process] in
                    if let process { self?.stopUnreadyServer(process, reason: .outputClosed) }
                }
            }
            return
        }
        // Scan only new bytes. Reads can split UTF-8 and CRLF across callbacks.
        var openBrowser = false
        var remaining = data
        while !remaining.isEmpty {
            let room = Self.maxBufferedLine - startupOutput.count
            let window = remaining.prefix(room + 1)
            guard let newline = window.firstIndex(of: 0x0A) else {
                startupOutput.append(window.prefix(room))
                remaining = remaining.dropFirst(room)
                guard let next = remaining.first else { break }
                wrapDiagnostic(before: next)
                continue
            }
            startupOutput.append(window[..<newline])
            remaining = remaining[window.index(after: newline)...]
            if startupOutput.last == 0x0D { startupOutput.removeLast() }
            // Only a real LF ends a diagnostic. A continuation may look like a control line.
            if streamingDiagnostic {
                writeDiagnostic(startupOutput)
                streamingDiagnostic = false
                startupOutput = Data()
                continue
            }
            let line = String(decoding: startupOutput, as: UTF8.self)
            startupOutput = Data()
            let prefix = "OPENGO_READY "
            // During shutdown, keep logging diagnostics without acting on control lines.
            // Only the bound server root can complete startup. Port zero is a listen request.
            if !quitting, startupFailure == nil, address == nil, line.hasPrefix(prefix), process.isRunning,
                let url = URL(string: String(line.dropFirst(prefix.count))),
                let port = url.port, (1...65535).contains(port),
                line == "\(prefix)http://127.0.0.1:\(port)/" {
                address = url
                openBrowser = true
            } else if !quitting, startupFailure == nil, address == nil, let problem = Self.serverModuleProblems[line] {
                serverModuleProblem = problem
            } else if !quitting, address == nil, let ports = reportedBusyPorts(line) {
                // The child may already have exited by the time its last line arrives.
                busyPorts = ports
            } else {
                try? logFile?.write(contentsOf: Data((line + "\n").utf8))
            }
        }
        // A browser failure alert can run the next read. Finish this one first.
        if openBrowser { showOpenGo() }
    }

    private func wrapDiagnostic(before next: UInt8) {
        // If the next byte continues a UTF-8 scalar, carry the lead byte and its
        // partial sequence across the wrap. A scalar occupies at most four bytes.
        var end = startupOutput.endIndex
        if next & 0xC0 == 0x80,
            let lead = startupOutput.suffix(3).lastIndex(where: { $0 & 0xC0 != 0x80 }) {
            end = lead
        }
        writeDiagnostic(startupOutput[..<end])
        startupOutput = Data(startupOutput[end...])
        streamingDiagnostic = true
    }

    private func writeDiagnostic(_ bytes: Data) {
        // The child writes stderr directly to this file. Frame each section in
        // one write so stderr on either side cannot join an unfinished line.
        try? logFile?.write(contentsOf: Data([0x0A]) + bytes + Data([0x0A]))
    }

    private func reportedBusyPorts(_ line: String) -> ClosedRange<UInt16>? {
        guard line.hasPrefix("OPENGO_PORTS_BUSY ") else { return nil }
        let fields = line.split(separator: " ")
        guard fields.count == 3, let first = UInt16(fields[1]), let last = UInt16(fields[2]),
            first > 0, first <= last, line == "OPENGO_PORTS_BUSY \(first) \(last)" else { return nil }
        return first...last
    }

    private func serverScriptProblem(exitStatus: Int32) -> String? {
        guard exitStatus == 0 || exitStatus == 1, let resources = Bundle.main.resourceURL else { return nil }
        // An empty entry point exits successfully. An empty module leaves createServer undefined.
        var scripts = ["desktop-server.cjs"]
        if exitStatus == 1 { scripts.append("opengo/app/server/server.js") }
        for script in scripts {
            let path = resources.appendingPathComponent(script).path
            var info = stat()
            guard stat(path, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
                FileManager.default.isReadableFile(atPath: path) else {
                return "OpenGo can’t read the bundled server file \(script)."
            }
            if info.st_size == 0 { return "The bundled server file \(script) is empty." }
        }
        return exitStatus == 1 ? serverModuleProblem : nil
    }

    private func serverExited(_ process: Process, waitForOutput: Bool = true) {
        guard server === process else { return }
        if waitForOutput && readyPipe != nil {
            // Allow final stdout to reach receive(), even if termination arrived first.
            // A descendant holding the pipe open must not block Quit or Retry indefinitely.
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.exitGrace) { [weak self, weak process] in
                if let process { self?.serverExited(process, waitForOutput: false) }
            }
            return
        }
        if quitting {
            clearServer()
            NSApp.reply(toApplicationShouldTerminate: true)
            return
        }
        var message: String
        if startupFailure == .outputClosed {
            message = "The local server closed its output before it was ready."
        } else if startupFailure == .timeout {
            message = "The local server did not respond within \(Self.startupTimeout) seconds."
        } else if process.terminationReason == .uncaughtSignal {
            message = "The local server was stopped by signal \(process.terminationStatus)."
        } else if address == nil && process.terminationStatus == EACCES {
            message = "macOS denied OpenGo permission to listen on 127.0.0.1. " +
                "Check whether security software or a device policy blocks local servers, then choose Retry."
        } else if address == nil && process.terminationStatus == EADDRNOTAVAIL {
            message = "The local address 127.0.0.1 is unavailable. " +
                "Check that your Mac’s loopback interface is enabled, then choose Retry."
        } else if address == nil && process.terminationStatus == EADDRINUSE {
            if let busyPorts {
                let first = busyPorts.lowerBound, last = busyPorts.upperBound
                message = first == last ? "Local port \(first) on 127.0.0.1 is in use. " :
                    "Local ports \(first)-\(last) on 127.0.0.1 are in use. "
                let action = first == last ? "free this port" : "free one of these ports"
                message += "Quit any other copy of OpenGo or \(action), then choose Retry."
            } else {
                let advice = availableLog == nil ? "Quit any other copy of OpenGo" :
                    "Quit any other copy of OpenGo or free a port listed in the log"
                message = "All local ports OpenGo tried are in use. \(advice) before retrying."
            }
        } else {
            message = "The local server exited with status \(process.terminationStatus)."
            if address == nil, let problem = serverScriptProblem(exitStatus: process.terminationStatus) {
                message += " \(problem) Reinstall OpenGo from the disk image."
            } else if address == nil, process.terminationStatus == 1, let support = process.currentDirectoryURL,
                !FileManager.default.isWritableFile(atPath: support.path) {
                // Check only after a failed start. A read-only folder may still support online play.
                message += " OpenGo can’t write to its data folder. Check that the folder is available " +
                    "and you have write permission, then choose Retry.\n\n\(support.path)"
            }
        }
        // Both streams can end mid-line. Separate stderr, buffered stdout and the failure message.
        let pending = startupOutput.isEmpty ? "" : String(decoding: startupOutput, as: UTF8.self) + "\n"
        startupOutput = Data()
        try? logFile?.write(contentsOf: Data("\n\(pending)\(message)\n".utf8))
        clearServer(keepLogLocked: true)
        if offerRetry(message) && server == nil {
            showOpenGo()
        }
    }

    private func closeLifetimePipe() {
        try? lifetimePipe?.fileHandleForWriting.close()
        lifetimePipe = nil
    }

    private func clearServer(keepLogLocked: Bool = false) {
        readyPipe?.fileHandleForReading.readabilityHandler = nil
        try? readyPipe?.fileHandleForReading.close()
        closeLifetimePipe()
        if !startupOutput.isEmpty { writeDiagnostic(startupOutput) }
        // The alert and Finder still refer to this log after Cancel.
        if keepLogLocked, let logFile {
            idleLog = logFile
        } else {
            try? logFile?.close()
        }
        readyPipe = nil
        logFile = nil
        server = nil
        address = nil
        busyPorts = nil
        serverModuleProblem = nil
        startupFailure = nil
        startupOutput = Data()
        streamingDiagnostic = false
    }

    private func offerRetry(_ message: String) -> Bool {
        // The modal run loop can deliver a Dock reopen after we cleared the failed server.
        awaitingRetry = true
        defer { awaitingRetry = false }
        return showError(message, actionTitle: "Retry")
    }

    @discardableResult
    private func showError(_ message: String, actionTitle: String? = nil) -> Bool {
        let alert = NSAlert()
        alert.messageText = "OpenGo"
        if let logURL = availableLog {
            alert.informativeText = message + "\n\nLog: " + logURL.path
        } else {
            alert.informativeText = message
        }
        alert.alertStyle = .warning
        if let actionTitle {
            alert.addButton(withTitle: actionTitle)
            alert.addButton(withTitle: "Cancel")
        }
        NSApp.activate(ignoringOtherApps: true)
        let response = alert.runModal()
        return actionTitle != nil && response == .alertFirstButtonReturn
    }

    private func stopServer(_ server: Process) {
        server.terminate()
        // The server also shuts down on stdin EOF, even if SIGTERM is ignored.
        closeLifetimePipe()
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
            if self.server === server && server.isRunning {
                kill(server.processIdentifier, SIGKILL)
            }
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let server else { return .terminateNow }
        // Even after the child exits, serverExited may still be draining queued
        // output. Let it flush the log and reply to Quit within its existing grace period.
        quitting = true
        if server.isRunning && startupFailure == nil { stopServer(server) }
        return .terminateLater
    }
}

@main
enum OpenGo {
    static func main() {
        let application = NSApplication.shared
        let launcher = Launcher()
        application.setActivationPolicy(.regular)
        application.delegate = launcher
        application.run()
    }
}
