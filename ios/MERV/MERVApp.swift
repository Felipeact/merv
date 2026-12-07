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

    func openVoice() { voiceOpen = true }
}

let mervCyan = Color(red: 0, green: 0.898, blue: 1)
let mervBackground = Color(red: 0.004, green: 0.024, blue: 0.047)

struct RootView: View {
    @ObservedObject private var settings = CoreSettings.shared
    @ObservedObject private var router = AppRouter.shared
    @StateObject private var voice = VoiceMode()
    @State private var showSettings = false
    @State private var failure: String?
    @State private var reloadToken = 0

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            mervBackground.ignoresSafeArea()

            if let url = settings.coreURL {
                CoreWebView(url: url, reloadToken: reloadToken, voiceActive: router.voiceOpen, failure: $failure)
                    .ignoresSafeArea()

                if let failure {
                    unreachable(failure)
                }

                voiceButton
                    .padding(.trailing, 18)
                    .padding(.bottom, 26)
            } else {
                NavigationStack {
                    SettingsView(firstRun: true)
                }
            }
        }
        .fullScreenCover(isPresented: $router.voiceOpen) {
            VoiceView(voice: voice, openSettings: {
                router.voiceOpen = false
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { showSettings = true }
            })
        }
        .sheet(isPresented: $showSettings) {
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
            Image(systemName: "waveform")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(mervBackground)
                .frame(width: 54, height: 54)
                .background(Circle().fill(mervCyan))
                .shadow(color: mervCyan.opacity(0.6), radius: 12)
        }
        .accessibilityLabel("Talk to MERV")
        .contextMenu {
            Button("Settings", systemImage: "gearshape") { showSettings = true }
            Button("Reload", systemImage: "arrow.clockwise") { reloadToken += 1 }
        }
    }

    private func unreachable(_ text: String) -> some View {
        VStack(spacing: 16) {
            Image(systemName: "wifi.exclamationmark")
                .font(.system(size: 44))
                .foregroundStyle(mervCyan)
            Text(text)
                .multilineTextAlignment(.center)
                .foregroundStyle(.white)
            Text("Check that Tailscale is on, on this iPhone, and that MERV Core is running.")
                .font(.footnote)
                .multilineTextAlignment(.center)
                .foregroundStyle(.white.opacity(0.6))
            HStack(spacing: 12) {
                Button("Try again") { reloadToken += 1 }
                    .buttonStyle(.borderedProminent)
                Button("Settings") { showSettings = true }
                    .buttonStyle(.bordered)
            }
            .tint(mervCyan)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(mervBackground.ignoresSafeArea())
    }
}
