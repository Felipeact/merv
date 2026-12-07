import SwiftUI

/// The voice mode, in the command-centre look: MERV's core in the middle, what
/// you said and what he answered as console bubbles, and the mic below. Tap
/// the core or the mic to talk, to finish, or to interrupt him.
struct VoiceView: View {
    @ObservedObject var voice: VoiceMode
    let openSettings: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let look = CoreLook(voice.phase)
        ZStack {
            NXBackground().ignoresSafeArea()

            VStack(spacing: 0) {
                topBar(look)

                Spacer(minLength: 8)

                NXCore(phase: voice.phase, level: voice.level)
                    .frame(width: 300, height: 300)
                    .contentShape(Circle())
                    .onTapGesture { voice.tap() }
                    .accessibilityLabel(look.hint)
                    .accessibilityAddTraits(.isButton)

                Text(look.label)
                    .font(NX.orbitron(16))
                    .tracking(4)
                    .foregroundStyle(look.color)
                    .shadow(color: look.color.opacity(0.8), radius: 8)
                    .padding(.top, 4)
                Text(look.hint)
                    .font(NX.mono(10))
                    .tracking(1.5)
                    .foregroundStyle(.white.opacity(0.35))
                    .padding(.top, 4)

                Spacer(minLength: 8)

                transcript
                    .frame(maxHeight: 230)

                micButton(look)
                    .padding(.top, 12)
                    .padding(.bottom, 14)
            }
        }
        .onAppear { voice.start() }
        .onDisappear { voice.stop() }
    }

    private func topBar(_ look: CoreLook) -> some View {
        HStack(spacing: 10) {
            LogoMark()
            VStack(alignment: .leading, spacing: 1) {
                Text("MERV")
                    .font(NX.orbitron(13, .bold))
                    .tracking(2)
                    .foregroundStyle(NX.cyan)
                    .shadow(color: NX.cyan.opacity(0.6), radius: 6)
                HStack(spacing: 6) {
                    Circle().fill(look.color).frame(width: 6, height: 6).shadow(color: look.color, radius: 3)
                    Text("VOICE MODE")
                        .font(NX.mono(9))
                        .tracking(1.2)
                        .foregroundStyle(look.color)
                }
            }
            Spacer()
            NXIconButton(systemName: "gearshape", label: "Settings", action: openSettings)
            NXIconButton(systemName: "xmark", tint: NX.red, label: "Close") {
                voice.stop()
                dismiss()
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(Color(red: 0.004, green: 0.043, blue: 0.102).opacity(0.85))
        .overlay(alignment: .bottom) { Rectangle().fill(NX.cyan.opacity(0.15)).frame(height: 1) }
    }

    private var transcript: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 12) {
                    if !voice.heard.isEmpty {
                        Bubble(text: voice.heard, mine: true)
                    }
                    if !voice.answer.isEmpty {
                        Bubble(text: voice.answer, mine: false)
                    }
                    if case let .failed(text) = voice.phase, text != voice.answer {
                        Text(text)
                            .font(NX.rajdhani(14))
                            .foregroundStyle(NX.amber)
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .nxGlass(NX.amber, radius: 12)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 16)
            }
            .onChange(of: voice.answer) { _, _ in withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
        }
    }

    private func micButton(_ look: CoreLook) -> some View {
        Button { voice.tap() } label: {
            TimelineView(.animation) { context in
                let t = context.date.timeIntervalSinceReferenceDate
                ZStack {
                    if voice.phase == .listening {
                        ForEach(0 ..< 2, id: \.self) { i in
                            let p = (t / 1.2 + Double(i) * 0.5).truncatingRemainder(dividingBy: 1)
                            Circle()
                                .stroke(look.color.opacity(0.6 * (1 - p)), lineWidth: 1)
                                .scaleEffect(1 + 0.8 * p)
                        }
                    }
                    if voice.phase == .thinking {
                        Circle()
                            .trim(from: 0, to: 0.25)
                            .stroke(look.color, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                            .frame(width: 76, height: 76)
                            .rotationEffect(.degrees(t * 360))
                    }
                    Circle()
                        .fill(Color(red: 0, green: 0.04, blue: 0.1).opacity(0.9))
                    Circle()
                        .strokeBorder(look.color, lineWidth: 2)
                        .shadow(color: look.color.opacity(0.5), radius: 10)
                    Image(systemName: voice.phase == .listening ? "mic.slash.fill" : "mic.fill")
                        .font(.system(size: 22, weight: .semibold))
                        .foregroundStyle(look.color)
                }
                .frame(width: 62, height: 62)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(look.hint)
    }
}

/// Colour and words for each phase, as the web core shows them.
struct CoreLook {
    let color: Color
    let label: String
    let hint: String
    let busy: Bool

    init(_ phase: VoiceMode.Phase) {
        switch phase {
        case .idle: color = NX.cyan; label = "STANDBY"; hint = "TAP TO TALK"; busy = false
        case .listening: color = NX.green; label = "LISTENING"; hint = "TAP WHEN DONE"; busy = false
        case .thinking: color = NX.amber; label = "PROCESSING"; hint = "THINKING IT THROUGH"; busy = true
        case .speaking: color = NX.purple; label = "RESPONDING"; hint = "TAP TO INTERRUPT"; busy = false
        case .failed: color = NX.red; label = "ERROR"; hint = "TAP TO TRY AGAIN"; busy = false
        }
    }
}

/// A console bubble: yours on the right in purple, MERV's on the left in cyan.
private struct Bubble: View {
    let text: String
    let mine: Bool

    var body: some View {
        let accent = mine ? NX.purple : NX.cyan
        HStack(alignment: .top, spacing: 8) {
            if mine { Spacer(minLength: 40) } else { dot(accent) }
            Text(text)
                .font(NX.rajdhani(16))
                .foregroundStyle(mine ? Color(red: 0.86, green: 0.78, blue: 1) : NX.text)
                .lineSpacing(2)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(
                    UnevenRoundedRectangle(topLeadingRadius: mine ? 16 : 4, bottomLeadingRadius: 16,
                                           bottomTrailingRadius: 16, topTrailingRadius: mine ? 4 : 16)
                        .fill(accent.opacity(mine ? 0.12 : 0.05)))
                .overlay(
                    UnevenRoundedRectangle(topLeadingRadius: mine ? 16 : 4, bottomLeadingRadius: 16,
                                           bottomTrailingRadius: 16, topTrailingRadius: mine ? 4 : 16)
                        .strokeBorder(accent.opacity(mine ? 0.3 : 0.2), lineWidth: 1))
            if mine { dot(accent) } else { Spacer(minLength: 40) }
        }
    }

    private func dot(_ c: Color) -> some View {
        ZStack {
            Circle().fill(c.opacity(0.12))
            Circle().strokeBorder(c.opacity(0.35), lineWidth: 1)
            Circle().fill(c).frame(width: 6, height: 6)
        }
        .frame(width: 24, height: 24)
        .padding(.top, 2)
    }
}

/// The turning ring and dot of the top bar's logo.
struct LogoMark: View {
    var body: some View {
        TimelineView(.animation) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            ZStack {
                Circle()
                    .trim(from: 0, to: 0.75)
                    .stroke(NX.cyan.opacity(0.6), lineWidth: 1.5)
                    .rotationEffect(.degrees(t * 45))
                Circle()
                    .stroke(NX.cyan.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
                    .padding(6)
                Circle().fill(NX.cyan).frame(width: 8, height: 8).shadow(color: NX.cyan, radius: 5)
            }
            .frame(width: 32, height: 32)
        }
    }
}

/// MERV's core: rings that turn, pulses that grow with your voice, and an orb
/// in the colour of the moment.
struct NXCore: View {
    let phase: VoiceMode.Phase
    let level: Float

    var body: some View {
        let look = CoreLook(phase)
        TimelineView(.animation) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            let lvl = CGFloat(level)
            let live = phase == .listening || phase == .speaking
            let pulse: CGFloat = live ? 1 + 0.05 + lvl * 0.12 : 1 + 0.025 * CGFloat(sin(t * 2))
            let period: Double = phase == .idle ? 3 : phase == .listening ? 0.9 : 0.6

            ZStack {
                Circle()
                    .stroke(NX.cyan.opacity(0.12), style: StrokeStyle(lineWidth: 1, dash: [4, 6]))
                    .frame(width: 290, height: 290)
                    .rotationEffect(.degrees(t * 9))
                Circle()
                    .stroke(look.color.opacity(0.22), lineWidth: 1)
                    .frame(width: 256, height: 256)
                    .rotation3DEffect(.degrees(20), axis: (x: 1, y: 0, z: 0))
                    .rotationEffect(.degrees(t * 18))
                ZStack {
                    Circle().stroke(look.color.opacity(0.3), lineWidth: 1.5)
                    Circle().trim(from: 0, to: 0.25).stroke(look.color, lineWidth: 1.5)
                }
                .frame(width: 222, height: 222)
                .rotationEffect(.degrees(-t * 26))
                ZStack {
                    Circle().trim(from: 0.05, to: 0.2).stroke(look.color.opacity(0.5), lineWidth: 1)
                    Circle().trim(from: 0.55, to: 0.7).stroke(look.color.opacity(0.5), lineWidth: 1)
                }
                .frame(width: 180, height: 180)
                .rotationEffect(.degrees(t * (look.busy ? 120 : 45)))

                ForEach(0 ..< 2, id: \.self) { i in
                    let p = (t / (period * 1.3) + Double(i) * 0.45).truncatingRemainder(dividingBy: 1)
                    Circle()
                        .stroke(look.color.opacity(0.5 * (1 - p)), lineWidth: 1)
                        .frame(width: 150, height: 150)
                        .scaleEffect(1 + 0.5 * p)
                }

                ZStack {
                    Circle()
                        .fill(RadialGradient(colors: [look.color.opacity(0.25), Color(red: 0, green: 0.02, blue: 0.08).opacity(0.9), .black],
                                             center: UnitPoint(x: 0.35, y: 0.35), startRadius: 0, endRadius: 90))
                    Circle()
                        .fill(RadialGradient(colors: [look.color.opacity(0.2), .clear], center: .center, startRadius: 0, endRadius: 50))
                        .padding(18)
                        .opacity(0.6 + 0.4 * sin(t * 2 * .pi / period))
                    Circle()
                        .strokeBorder(look.color, lineWidth: 2)
                    VStack(spacing: 6) {
                        Reticle(color: look.color)
                            .frame(width: 36, height: 36)
                            .rotationEffect(.degrees(look.busy ? t * 180 : 0))
                            .shadow(color: look.color, radius: 5)
                        Text("MERV")
                            .font(NX.orbitron(8))
                            .tracking(2.5)
                            .foregroundStyle(look.color)
                    }
                }
                .frame(width: 136, height: 136)
                .shadow(color: look.color.opacity(0.55), radius: 22 + lvl * 30)
                .scaleEffect(pulse)
            }
        }
    }
}

/// The core's crosshair mark.
struct Reticle: View {
    let color: Color
    var body: some View {
        Canvas { ctx, size in
            let s = min(size.width, size.height) / 40
            let c = CGPoint(x: size.width / 2, y: size.height / 2)
            func circle(_ r: CGFloat) -> Path { Path(ellipseIn: CGRect(x: c.x - r * s, y: c.y - r * s, width: 2 * r * s, height: 2 * r * s)) }
            ctx.stroke(circle(16), with: .color(color.opacity(0.6)), lineWidth: 1)
            ctx.stroke(circle(10), with: .color(color), lineWidth: 1.5)
            ctx.fill(circle(4), with: .color(color))
            var lines = Path()
            for (a, b) in [((20, 2), (20, 9)), ((20, 31), (20, 38)), ((2, 20), (9, 20)), ((31, 20), (38, 20))] {
                lines.move(to: CGPoint(x: CGFloat(a.0) * s, y: CGFloat(a.1) * s))
                lines.addLine(to: CGPoint(x: CGFloat(b.0) * s, y: CGFloat(b.1) * s))
            }
            ctx.stroke(lines, with: .color(color), lineWidth: 1.5)
        }
    }
}
