import SwiftUI

@main
struct MERVApp: App {
    var body: some Scene {
        WindowGroup {
            RootView()
                .preferredColorScheme(.dark)
        }
    }
}

/// What Siri, the Action Button and merv:// links ask the screens to do.
final class AppRouter: ObservableObject {
    static let shared = AppRouter()
    @Published var voiceOpen = false
    /// Asked for by the page (its settings) or the long-press menu.
    @Published var settingsOpen = false
    /// The page has its own mic button that opens the voice mode, so the
    /// floating one would only sit on top of it. An older Core page never
    /// says so and keeps the floating button.
    @Published var pageHasVoiceButton = false

    func openVoice() { voiceOpen = true }
}

let mervCyan = NX.cyan
let mervBackground = NX.background

struct RootView: View {
    @ObservedObject private var settings = CoreSettings.shared
    @ObservedObject private var router = AppRouter.shared
    @StateObject private var voice = VoiceMode()
    @State private var failure: String?
    @State private var reloadToken = 0

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            NXBackground().ignoresSafeArea()

            if let url = settings.coreURL {
                CoreWebView(url: url, reloadToken: reloadToken, voiceActive: router.voiceOpen, failure: $failure)
                    .ignoresSafeArea()

                if let failure {
                    unreachable(failure)
                }

                if !router.pageHasVoiceButton || failure != nil {
                    voiceButton
                        .padding(.trailing, 18)
                        .padding(.bottom, 26)
                }
            } else {
                NavigationStack {
                    SettingsView(firstRun: true)
                }
            }
        }
        .fullScreenCover(isPresented: $router.voiceOpen) {
            VoiceView(voice: voice, openSettings: {
                router.voiceOpen = false
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { router.settingsOpen = true }
            })
        }
        .sheet(isPresented: $router.settingsOpen) {
            NavigationStack { SettingsView(firstRun: false) }
        }
        .onOpenURL { url in
            if settings.apply(setupLink: url) {
                reloadToken += 1
            } else if url.scheme == "merv", url.host == "talk" {
                router.openVoice()
            }
        }
    }

    private var voiceButton: some View {
        Button {
            router.openVoice()
        } label: {
            Image(systemName: "mic.fill")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(NX.cyan)
                .frame(width: 56, height: 56)
                .background(Circle().fill(Color(red: 0, green: 0.04, blue: 0.1).opacity(0.92)))
                .overlay(Circle().strokeBorder(NX.cyan, lineWidth: 2))
                .shadow(color: NX.cyan.opacity(0.5), radius: 12)
        }
        .accessibilityLabel("Talk to MERV")
        .contextMenu {
            Button("Settings", systemImage: "gearshape") { router.settingsOpen = true }
            Button("Reload", systemImage: "arrow.clockwise") { reloadToken += 1 }
        }
    }

    private func unreachable(_ text: String) -> some View {
        VStack(spacing: 18) {
            Image(systemName: "wifi.exclamationmark")
                .font(.system(size: 40))
                .foregroundStyle(NX.amber)
                .shadow(color: NX.amber.opacity(0.6), radius: 10)
            Text("CORE OFFLINE")
                .font(NX.orbitron(15))
                .tracking(3)
                .foregroundStyle(NX.cyan)
            Text(text)
                .font(NX.rajdhani(15))
                .multilineTextAlignment(.center)
                .foregroundStyle(NX.text)
            Text("Check that Tailscale is on, on this iPhone, and that MERV Core is running.")
                .font(NX.mono(11))
                .multilineTextAlignment(.center)
                .foregroundStyle(.white.opacity(0.45))
            HStack(spacing: 12) {
                pill("TRY AGAIN", NX.cyan) { reloadToken += 1 }
                pill("SETTINGS", NX.purple) { router.settingsOpen = true }
            }
        }
        .padding(24)
        .nxGlass(NX.amber)
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(NXBackground().ignoresSafeArea())
    }

    private func pill(_ title: String, _ tint: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(NX.mono(11))
                .tracking(1)
                .foregroundStyle(tint)
                .padding(.horizontal, 18)
                .padding(.vertical, 10)
                .background(RoundedRectangle(cornerRadius: 12).fill(tint.opacity(0.12)))
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(tint.opacity(0.4), lineWidth: 1))
        }
    }
}
