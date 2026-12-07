import SwiftUI

/// The voice mode: a full screen orb, what MERV heard, what he said. Tap the
/// orb to talk, to finish, or to interrupt him.
struct VoiceView: View {
    @ObservedObject var voice: VoiceMode
    let openSettings: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack {
            mervBackground.ignoresSafeArea()

            VStack(spacing: 0) {
                HStack {
                    Button(action: openSettings) {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel("Settings")
                    Spacer()
                    Text("MERV")
                        .font(.system(.headline, design: .monospaced))
                        .tracking(6)
                        .foregroundStyle(mervCyan)
                    Spacer()
                    Button {
                        voice.stop()
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .accessibilityLabel("Close")
                }
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(.white.opacity(0.8))
                .padding(.horizontal, 22)
                .padding(.top, 8)

                Spacer()

                Orb(phase: voice.phase, level: voice.level)
                    .frame(width: 230, height: 230)
                    .contentShape(Circle())
                    .onTapGesture { voice.tap() }
                    .accessibilityLabel(status)
                    .accessibilityAddTraits(.isButton)

                Text(status)
                    .font(.system(.subheadline, design: .monospaced))
                    .tracking(2)
                    .foregroundStyle(mervCyan.opacity(0.85))
                    .padding(.top, 28)

                Spacer()

                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        if !voice.heard.isEmpty {
                            Text(voice.heard)
                                .foregroundStyle(.white.opacity(0.55))
                        }
                        if !voice.answer.isEmpty {
                            Text(voice.answer)
                                .foregroundStyle(.white)
                        }
                        if case let .failed(text) = voice.phase, text != voice.answer {
                            Text(text)
                                .foregroundStyle(.orange)
                        }
                    }
                    .font(.system(size: 19))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 26)
                }
                .frame(maxHeight: 220)
                .padding(.bottom, 20)
            }
        }
        .onAppear { voice.start() }
        .onDisappear { voice.stop() }
    }

    private var status: String {
        switch voice.phase {
        case .idle: return "TAP TO TALK"
        case .listening: return voice.heard.isEmpty ? "LISTENING" : "LISTENING · TAP WHEN DONE"
        case .thinking: return "THINKING"
        case .speaking: return "TAP TO INTERRUPT"
        case .failed: return "TAP TO TRY AGAIN"
        }
    }
}

/// MERV's core, alive: it swells with your voice, turns while he thinks and
/// pulses while he speaks.
struct Orb: View {
    let phase: VoiceMode.Phase
    let level: Float

    var body: some View {
        TimelineView(.animation) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            let lvl = CGFloat(level)
            let pulse: CGFloat = {
                switch phase {
                case .listening: return 0.92 + 0.22 * lvl
                case .speaking: return 0.96 + 0.06 * CGFloat(sin(t * 7))
                case .thinking: return 0.9 + 0.03 * CGFloat(sin(t * 3))
                default: return 0.86 + 0.02 * CGFloat(sin(t * 1.5))
                }
            }()
            let dim = phase == .idle || isFailed ? 0.45 : 1.0

            ZStack {
                Circle()
                    .fill(RadialGradient(colors: [mervCyan.opacity(0.35 * dim), .clear],
                                         center: .center, startRadius: 10, endRadius: 140))
                    .scaleEffect(pulse * 1.15)

                Hexagon()
                    .stroke(mervCyan.opacity(0.9 * dim), lineWidth: 5)
                    .shadow(color: mervCyan.opacity(0.8 * dim), radius: 10)
                    .rotationEffect(.degrees(phase == .thinking ? t * 60 : 0))
                    .scaleEffect(0.85)

                Circle()
                    .strokeBorder(mervCyan.opacity(0.45 * dim), style: StrokeStyle(lineWidth: 2, dash: [10, 8]))
                    .rotationEffect(.degrees(-t * 20))
                    .scaleEffect(0.5)

                Circle()
                    .fill(RadialGradient(colors: [.white.opacity(dim), mervCyan.opacity(dim), mervCyan.opacity(0)],
                                         center: .center, startRadius: 0, endRadius: 60))
                    .scaleEffect(0.45 * pulse)
            }
        }
    }

    private var isFailed: Bool {
        if case .failed = phase { return true }
        return false
    }
}

struct Hexagon: Shape {
    func path(in rect: CGRect) -> Path {
        let c = CGPoint(x: rect.midX, y: rect.midY)
        let r = min(rect.width, rect.height) / 2
        var p = Path()
        for i in 0 ..< 6 {
            let a = CGFloat.pi / 3 * CGFloat(i) - CGFloat.pi / 2
            let pt = CGPoint(x: c.x + r * cos(a), y: c.y + r * sin(a))
            if i == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
        }
        p.closeSubpath()
        return p
    }
}
