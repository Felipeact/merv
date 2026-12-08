import SwiftUI
import UIKit

/// Where the Core is, its token, and the voice language. Shown on first run
/// and from the long-press menu on the voice button.
struct SettingsView: View {
    let firstRun: Bool
    @ObservedObject private var settings = CoreSettings.shared
    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var token = ""
    @State private var language: VoiceLanguage = .english

    var body: some View {
        Form {
            if firstRun {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("CONNECT TO MERV CORE")
                            .font(NX.orbitron(17))
                            .tracking(2)
                            .foregroundStyle(NX.cyan)
                            .shadow(color: NX.cyan.opacity(0.5), radius: 8)
                        Text("On the Core, run **merv-core info**. It shows the Phone app address and the Token. Keep Tailscale on, on this iPhone.")
                            .font(NX.rajdhani(16))
                            .foregroundStyle(NX.text.opacity(0.75))
                    }
                    .padding(.vertical, 6)
                }
            }

            Section {
                TextField("merv-core.your-tailnet.ts.net", text: $address)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                pasteButton { address = $0 }
            } header: {
                sectionHeader("Core address")
            } footer: {
                if !address.isEmpty && CoreSettings.normalize(address) == nil {
                    Text("That doesn't look like an address.").foregroundStyle(.orange)
                }
            }

            Section {
                SecureField("Token", text: $token)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                pasteButton { token = $0 }
            } header: {
                sectionHeader("Token")
            } footer: {
                Text("Lets the voice mode, Siri and the Action Button talk to MERV. Kept in this iPhone's Keychain.")
            }

            Section {
                Picker("Language", selection: $language) {
                    ForEach(VoiceLanguage.allCases) { Text($0.label).tag($0) }
                }
            } header: {
                sectionHeader("Voice")
            }

            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text("“Hey Siri, talk to MERV” opens the voice mode.")
                    Text("“Hey Siri, ask MERV” asks without opening the app.")
                    Text("Action Button: Settings → Action Button → Shortcut → MERV → Talk to MERV.")
                }
                .font(NX.rajdhani(15))
                .foregroundStyle(NX.text.opacity(0.7))
            } header: {
                sectionHeader("Hands-free")
            }
        }
        .font(NX.rajdhani(17, semibold: true))
        .scrollContentBackground(.hidden)
        .background(NXBackground().ignoresSafeArea())
        .tint(NX.cyan)
        .navigationTitle(firstRun ? "" : "Settings")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !firstRun {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(firstRun ? "Connect" : "Save") { save() }
                    .disabled(CoreSettings.normalize(address) == nil)
            }
        }
        .onAppear {
            address = settings.coreAddress
            token = settings.token
            language = settings.language
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title.uppercased())
            .font(NX.mono(11))
            .tracking(1.5)
            .foregroundStyle(NX.cyan.opacity(0.7))
    }

    private func pasteButton(_ set: @escaping (String) -> Void) -> some View {
        Button {
            if let s = UIPasteboard.general.string {
                set(s.trimmingCharacters(in: .whitespacesAndNewlines))
            }
        } label: {
            Label("Paste", systemImage: "doc.on.clipboard")
        }
    }

    private func save() {
        // A pasted "Bearer abc…" is the same token.
        var t = token.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.lowercased().hasPrefix("bearer ") { t = String(t.dropFirst(7)).trimmingCharacters(in: .whitespaces) }
        settings.token = t
        settings.language = language
        settings.coreAddress = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if !firstRun { dismiss() }
    }
}
