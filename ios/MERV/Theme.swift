import SwiftUI

/// The command-centre look, shared with the web interface: dark glass, one
/// colour per kind of thing, Orbitron for headings, Rajdhani for text and
/// Share Tech Mono for labels. The fonts ship in Fonts/ (SIL Open Font License).
enum NX {
    static let cyan = Color(red: 0, green: 0.961, blue: 1)          // #00f5ff
    static let purple = Color(red: 0.659, green: 0.333, blue: 0.969) // #a855f7
    static let green = Color(red: 0.133, green: 0.773, blue: 0.369)  // #22c55e
    static let amber = Color(red: 0.961, green: 0.620, blue: 0.043)  // #f59e0b
    static let red = Color(red: 0.937, green: 0.267, blue: 0.267)    // #ef4444
    static let text = Color(red: 0.863, green: 0.922, blue: 1)       // #dcebff
    static let background = Color(red: 0.004, green: 0.031, blue: 0.071) // #010812
    static let panel = Color(red: 0, green: 0.039, blue: 0.11).opacity(0.65)

    static func orbitron(_ size: CGFloat, _ weight: Font.Weight = .semibold) -> Font {
        .custom("Orbitron-Regular", size: size).weight(weight)
    }

    static func rajdhani(_ size: CGFloat, semibold: Bool = false) -> Font {
        .custom(semibold ? "Rajdhani-SemiBold" : "Rajdhani-Medium", size: size)
    }

    static func mono(_ size: CGFloat) -> Font {
        .custom("ShareTechMono-Regular", size: size)
    }
}

/// The deep-blue field behind the native screens: a gradient, a faint grid
/// and two soft glows, as on the web.
struct NXBackground: View {
    var body: some View {
        ZStack {
            RadialGradient(
                colors: [Color(red: 0.027, green: 0.078, blue: 0.157),
                         Color(red: 0.008, green: 0.051, blue: 0.102),
                         NX.background,
                         Color(red: 0, green: 0.02, blue: 0.031)],
                center: UnitPoint(x: 0.5, y: 0.2), startRadius: 0, endRadius: 700)
            Canvas { ctx, size in
                var grid = Path()
                let step: CGFloat = 48
                var x: CGFloat = 0
                while x <= size.width { grid.move(to: CGPoint(x: x, y: 0)); grid.addLine(to: CGPoint(x: x, y: size.height)); x += step }
                var y: CGFloat = 0
                while y <= size.height { grid.move(to: CGPoint(x: 0, y: y)); grid.addLine(to: CGPoint(x: size.width, y: y)); y += step }
                ctx.stroke(grid, with: .color(NX.cyan.opacity(0.035)), lineWidth: 0.5)
            }
            Circle().fill(NX.cyan.opacity(0.06)).frame(width: 420, height: 420).blur(radius: 90).offset(y: -160)
            Circle().fill(NX.purple.opacity(0.06)).frame(width: 360, height: 360).blur(radius: 90).offset(x: -150, y: 320)
        }
    }
}

/// A dark glass card edged in its accent colour.
struct NXGlass: ViewModifier {
    var accent: Color = NX.cyan
    var radius: CGFloat = 16
    func body(content: Content) -> some View {
        content
            .background(RoundedRectangle(cornerRadius: radius).fill(NX.panel))
            .overlay(RoundedRectangle(cornerRadius: radius).strokeBorder(accent.opacity(0.18), lineWidth: 1))
    }
}

extension View {
    func nxGlass(_ accent: Color = NX.cyan, radius: CGFloat = 16) -> some View {
        modifier(NXGlass(accent: accent, radius: radius))
    }
}

/// The small square icon buttons of the top bar.
struct NXIconButton: View {
    let systemName: String
    var tint: Color = NX.cyan
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(tint.opacity(0.85))
                .frame(width: 36, height: 36)
                .background(RoundedRectangle(cornerRadius: 9).fill(tint.opacity(0.06)))
                .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(tint.opacity(0.25), lineWidth: 1))
        }
        .accessibilityLabel(label)
    }
}
