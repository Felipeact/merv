import AppIntents
import Foundation

/// "Hey Siri, talk to MERV", or the Action Button: opens MERV straight into
/// the voice mode.
struct TalkToMervIntent: AppIntent {
    static var title: LocalizedStringResource = "Talk to MERV"
    static var description = IntentDescription("Opens MERV and starts listening.")
    static var openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        AppRouter.shared.openVoice()
        return .result()
    }
}

/// "Hey Siri, ask MERV": Siri asks what, MERV Core answers, Siri reads it
/// out. Works without opening the app, also from the lock screen.
struct AskMervIntent: AppIntent {
    static var title: LocalizedStringResource = "Ask MERV"
    static var description = IntentDescription("Ask MERV a question and hear the answer.")

    @Parameter(title: "Question", requestValueDialog: "What do you want to ask?")
    var question: String

    static var parameterSummary: some ParameterSummary {
        Summary("Ask MERV \(\.$question)")
    }

    func perform() async throws -> some IntentResult & ProvidesDialog & ReturnsValue<String> {
        let say: String
        do {
            say = try await MervClient.ask(question).say
        } catch {
            say = (error as? LocalizedError)?.errorDescription ?? "Something went wrong."
        }
        return .result(value: say, dialog: IntentDialog(stringLiteral: say))
    }
}

struct MervShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: TalkToMervIntent(),
            phrases: [
                "Talk to \(.applicationName)",
                "Start \(.applicationName)",
                "Open \(.applicationName) voice",
            ],
            shortTitle: "Talk to MERV",
            systemImageName: "waveform"
        )
        AppShortcut(
            intent: AskMervIntent(),
            phrases: [
                "Ask \(.applicationName)",
                "Ask \(.applicationName) something",
            ],
            shortTitle: "Ask MERV",
            systemImageName: "bubble.left.and.bubble.right"
        )
    }
}
