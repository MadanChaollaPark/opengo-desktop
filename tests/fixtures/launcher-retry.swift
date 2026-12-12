// Record browser requests without contacting Launch Services.
struct NSWorkspace {
    static let shared = NSWorkspace()
    func open(_ url: URL) -> Bool {
        print(url.absoluteString)
        return true
    }
}

extension Launcher {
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

        let current = Process()
        let input = Pipe()
        current.executableURL = URL(fileURLWithPath: "/bin/cat")
        current.environment = [:]
        current.standardInput = input
        server = current
        try current.run()
        defer {
            try? input.fileHandleForWriting.close()
            current.waitUntilExit()
            clearServer()
        }

        // Old output must neither win readiness nor corrupt a split line.
        receive(stale, from: previous)
        receive(Data("OPENGO_RE".utf8), from: current)
        receive(Data("late fragment".utf8), from: previous)
        receive(Data("ADY http://127.0.0.1:17472/\n".utf8), from: current)
    }
}

let launcher = Launcher()
try launcher.checkRetry()
