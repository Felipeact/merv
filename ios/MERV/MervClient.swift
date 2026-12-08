import Foundation

/// What MERV Core's /ask answers (bridge/ask.mjs askReply): every key a string.
struct AskReply: Decodable {
    let say: String
    let url: String?
    let more: String?

    var wantsReply: Bool { more == "yes" }
}

enum AskError: LocalizedError {
    case notSetUp
    case noToken
    case unreachable
    case server(Int, String)

    var errorDescription: String? {
        switch self {
        case .notSetUp: return "MERV doesn't know where your Core is yet. Open MERV's settings and add its address."
        case .noToken: return "MERV needs the token from merv-core info. Add it in MERV's settings."
        case .unreachable: return "I can't reach MERV Core. Check that Tailscale is on."
        case let .server(code, text):
            return text.isEmpty ? "MERV Core answered with an error (\(code))." : text
        }
    }
}

/// The voice door into MERV Core: text in, one spoken answer out. The same
/// endpoint the Hello Merv Shortcut uses, so nothing changes on the Core.
enum MervClient {
    static func ask(_ text: String) async throws -> AskReply {
        guard let base = CoreSettings.storedCoreURL() else { throw AskError.notSetUp }
        let token = Keychain.load()
        guard !token.isEmpty else { throw AskError.noToken }

        var comps = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        comps.path = "/bridge/ask"
        // "ears": short spoken answers, and MERV says when he wants a reply.
        comps.queryItems = [URLQueryItem(name: "format", value: "json"), URLQueryItem(name: "from", value: "ears")]

        var req = URLRequest(url: comps.url!, timeoutInterval: 180)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["text": text])

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: req)
        } catch {
            throw AskError.unreachable
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        // Refusals come back in the same JSON shape, with something to say
        // ("check the token"), so read them out rather than a code.
        if let reply = try? JSONDecoder().decode(AskReply.self, from: data) {
            return reply
        }
        let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        throw AskError.server(status, String(text.prefix(200)))
    }
}

/// "Thanks", "that's all", "stop": the end of a conversation (bridge/ask.mjs isGoodbye).
func isGoodbye(_ question: String) -> Bool {
    let words = question.lowercased()
        .unicodeScalars.map { CharacterSet.letters.contains($0) || $0 == "'" ? Character($0) : " " }
    let q = String(words).split(separator: " ").joined(separator: " ")
    if q.isEmpty || q.split(separator: " ").count > 5 { return false }
    let pattern = "^(ok(ay)? )?(thanks?( you)?|thank you( merv)?|that'?s (all|it)|nothing( else)?|no(pe)?( thanks?)?|stop|bye|goodbye|cancel|never ?mind|obrigad[oa]|tchau|valeu|para|nada)( merv)?$"
    return q.range(of: pattern, options: .regularExpression) != nil
}
