import Foundation
import Security

/// The language MERV listens and speaks in on this iPhone.
enum VoiceLanguage: String, CaseIterable, Identifiable {
    case english = "en-US"
    case portuguese = "pt-BR"

    var id: String { rawValue }
    var label: String {
        switch self {
        case .english: return "English"
        case .portuguese: return "Português"
        }
    }
}

/// Where MERV Core is and the key for it: the two things `merv-core info` prints.
/// The address lives in UserDefaults; the token in the Keychain, readable once
/// the phone has been unlocked once since it started, so the conversation can
/// go on with the screen locked.
final class CoreSettings: ObservableObject {
    static let shared = CoreSettings()

    private static let coreKey = "coreAddress"
    private static let languageKey = "voiceLanguage"

    @Published var coreAddress: String {
        didSet { UserDefaults.standard.set(coreAddress, forKey: CoreSettings.coreKey) }
    }
    @Published var token: String {
        didSet { Keychain.save(token) }
    }
    @Published var language: VoiceLanguage {
        didSet { UserDefaults.standard.set(language.rawValue, forKey: CoreSettings.languageKey) }
    }

    init() {
        coreAddress = UserDefaults.standard.string(forKey: CoreSettings.coreKey) ?? ""
        token = Keychain.load()
        language = VoiceLanguage(rawValue: UserDefaults.standard.string(forKey: CoreSettings.languageKey) ?? "") ?? .english
    }

    var coreURL: URL? { CoreSettings.normalize(coreAddress) }

    /// For code that runs outside the app's screens (Siri, the Action Button).
    static func storedCoreURL() -> URL? { normalize(UserDefaults.standard.string(forKey: coreKey) ?? "") }

    static func storedLanguage() -> VoiceLanguage {
        VoiceLanguage(rawValue: UserDefaults.standard.string(forKey: languageKey) ?? "") ?? .english
    }

    /// "merv-core.tailnet.ts.net", "https://merv-core.tailnet.ts.net/", or the
    /// whole Hello Merv address pasted by mistake: all mean the Core's root.
    static func normalize(_ raw: String) -> URL? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return nil }
        if !s.contains("://") { s = "https://" + s }
        guard var c = URLComponents(string: s), let host = c.host, !host.isEmpty, host.contains(".") || host == "localhost" else {
            return nil
        }
        if c.scheme != "https" && c.scheme != "http" { c.scheme = "https" }
        c.path = ""
        c.query = nil
        c.fragment = nil
        c.user = nil
        c.password = nil
        return c.url
    }

    /// merv://setup?core=…&token=…, a link `merv-core info` can print, so
    /// nothing has to be typed on the phone.
    @discardableResult
    func apply(setupLink url: URL) -> Bool {
        guard url.scheme == "merv", url.host == "setup",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return false }
        var changed = false
        if let core = items.first(where: { $0.name == "core" })?.value, CoreSettings.normalize(core) != nil {
            coreAddress = core
            changed = true
        }
        if let t = items.first(where: { $0.name == "token" })?.value, !t.isEmpty {
            token = t
            changed = true
        }
        return changed
    }
}

enum Keychain {
    private static let service = "app.merv.ios.core-token"

    static func load() -> String {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data, let s = String(data: data, encoding: .utf8) else { return "" }
        return s
    }

    static func save(_ value: String) {
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
        ]
        SecItemDelete(base as CFDictionary)
        let v = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !v.isEmpty, let data = v.data(using: .utf8) else { return }
        var add = base
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }
}
