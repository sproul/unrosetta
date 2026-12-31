/// Runs the unrosetta CLI, which does all the work. The app has no migration logic of its own.
import Foundation

struct Command_Failure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

enum Command_Line_Client {
    /// Written into Info.plist by build_app.sh.
    private static func require_setting(_ key: String) throws -> String {
        guard let value = Bundle.main.object(forInfoDictionaryKey: key) as? String else {
            throw Command_Failure(message: "\(key) is missing from Info.plist; build the app with build_app.sh")
        }
        return value
    }

    private static func run_blocking(_ arguments: [String]) throws -> Data {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: try require_setting("UnrosettaNodePath"))
        process.arguments = [try require_setting("UnrosettaClientPath")] + arguments
        process.standardInput = FileHandle.nullDevice
        let output_pipe = Pipe()
        let log_url = FileManager.default.temporaryDirectory.appendingPathComponent("unrosetta-\(UUID().uuidString).log")
        FileManager.default.createFile(atPath: log_url.path, contents: nil)
        process.standardOutput = output_pipe
        process.standardError = try FileHandle(forWritingTo: log_url)
        try process.run()
        let output = output_pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw Command_Failure(message: last_failure(in: log_url)) }
        return output
    }

    private static func last_failure(in log_url: URL) -> String {
        let log = (try? String(contentsOf: log_url, encoding: .utf8)) ?? ""
        let failure = log.split(separator: "\n").last { $0.hasPrefix("FAIL ") }
        return failure.map { String($0.dropFirst(5)) } ?? "The unrosetta command failed."
    }

    static func run(_ arguments: [String]) async throws -> Data {
        try await Task.detached { try run_blocking(arguments) }.value
    }

    static func load_overview() async throws -> Overview {
        try JSONDecoder().decode(Overview.self, from: try await run(["overview", "--json"]))
    }
}
