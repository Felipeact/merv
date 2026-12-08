import AVFoundation
import Foundation
import Speech
import UIKit

/// The conversation: listen, send what was said to MERV Core, speak the
/// answer, listen again. Native rather than in the web page because iOS stops
/// a web page's microphone when the screen locks, and this keeps going.
///
/// MERV never listens while he is speaking (so he can't hear himself), and
/// stops listening after a stretch of silence, so the phone isn't left
/// listening in a pocket.
final class VoiceMode: NSObject, ObservableObject {
    enum Phase: Equatable {
        case idle
        case listening
        case thinking
        case speaking
        case failed(String)
    }

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var heard = ""
    @Published private(set) var answer = ""
    /// 0…1, the microphone's loudness, for the orb.
    @Published private(set) var level: Float = 0

    var isActive: Bool { phase != .idle }

    /// After this much quiet once they have spoken, the sentence is over.
    private let endOfSentence: TimeInterval = 1.3
    /// After this much quiet before they say anything, stop listening.
    private let giveUp: TimeInterval = 9

    private let engine = AVAudioEngine()
    private let synth = AVSpeechSynthesizer()
    private let spoken = SpeechDone()
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var sentenceTimer: Timer?
    private var giveUpTimer: Timer?
    private var asking: Task<Void, Never>?
    private var afterSpeaking: (() -> Void)?
    /// Bumped whenever a listen ends, so late callbacks from it are ignored.
    private var turn = 0

    override init() {
        super.init()
        synth.delegate = spoken
        spoken.onFinish = { [weak self] in
            DispatchQueue.main.async { self?.finishedSpeaking() }
        }
        NotificationCenter.default.addObserver(
            self, selector: #selector(interrupted(_:)),
            name: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance())
    }

    // MARK: - Controls

    /// Start a conversation: ask for the microphone if needed, then listen.
    func start() {
        guard phase == .idle || isFailed else { return }
        heard = ""
        answer = ""
        askPermission { [weak self] problem in
            guard let self else { return }
            if let problem { return self.fail(problem) }
            self.listen()
        }
    }

    /// The orb was tapped.
    func tap() {
        switch phase {
        case .idle, .failed: start()
        case .listening: endSentence()
        case .speaking:
            // Interrupt him and listen.
            afterSpeaking = nil
            synth.stopSpeaking(at: .immediate)
            listen()
        case .thinking: break
        }
    }

    /// Close: everything off, microphone released.
    func stop() {
        turn += 1
        asking?.cancel()
        asking = nil
        afterSpeaking = nil
        stopListening()
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        level = 0
        phase = .idle
    }

    private var isFailed: Bool {
        if case .failed = phase { return true }
        return false
    }

    // MARK: - Listening

    private func askPermission(_ done: @escaping (String?) -> Void) {
        SFSpeechRecognizer.requestAuthorization { status in
            guard status == .authorized else {
                return DispatchQueue.main.async {
                    done("MERV needs Speech Recognition. Allow it in Settings → MERV.")
                }
            }
            AVAudioApplication.requestRecordPermission { granted in
                DispatchQueue.main.async {
                    done(granted ? nil : "MERV needs the microphone. Allow it in Settings → MERV.")
                }
            }
        }
    }

    private func configureSession() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default,
                                options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])
        try session.setActive(true)
    }

    private func listen() {
        stopListening()
        turn += 1
        let myTurn = turn

        let locale = Locale(identifier: CoreSettings.shared.language.rawValue)
        if recognizer?.locale != locale { recognizer = SFSpeechRecognizer(locale: locale) }
        guard let recognizer, recognizer.isAvailable else {
            return fail("Speech recognition isn't available right now. Check that Siri & Dictation are on.")
        }

        do {
            try configureSession()
        } catch {
            return fail("The microphone is busy: \(error.localizedDescription)")
        }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        self.request = request

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            return fail("No microphone found.")
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format,
                         block: VoiceMode.tap(request: request) { [weak self] level in
                             DispatchQueue.main.async {
                                 guard let self, self.turn == myTurn else { return }
                                 self.level = level
                             }
                         })
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            return fail("Couldn't start the microphone: \(error.localizedDescription)")
        }

        heard = ""
        phase = .listening
        UIImpactFeedbackGenerator(style: .light).impactOccurred()

        task = recognizer.recognitionTask(with: request, resultHandler: VoiceMode.results { [weak self] text, final, failed in
            DispatchQueue.main.async {
                guard let self, self.turn == myTurn, self.phase == .listening else { return }
                if let text, !text.isEmpty {
                    self.heard = text
                    self.giveUpTimer?.invalidate()
                    self.restartSentenceTimer()
                    if final { self.endSentence() }
                } else if failed {
                    // Usually "no speech": treat like silence.
                    if self.heard.isEmpty { self.quiet() } else { self.endSentence() }
                }
            }
        })

        giveUpTimer = Timer.scheduledTimer(withTimeInterval: giveUp, repeats: false) { [weak self] _ in
            guard let self, self.turn == myTurn, self.phase == .listening, self.heard.isEmpty else { return }
            self.quiet()
        }
    }

    /// Built outside any actor, so the audio thread runs it as plain code.
    private static func tap(request: SFSpeechAudioBufferRecognitionRequest,
                            level: @escaping (Float) -> Void) -> AVAudioNodeTapBlock {
        return { buffer, _ in
            request.append(buffer)
            guard let data = buffer.floatChannelData?[0] else { return }
            let n = Int(buffer.frameLength)
            if n == 0 { return }
            var sum: Float = 0
            for i in 0 ..< n { sum += data[i] * data[i] }
            let rms = (sum / Float(n)).squareRoot()
            // Roughly: quiet room ≈ 0, normal speech ≈ 0.5–1.
            level(min(1, max(0, (20 * log10(max(rms, 1e-6)) + 55) / 40)))
        }
    }

    private static func results(_ out: @escaping (String?, Bool, Bool) -> Void) -> (SFSpeechRecognitionResult?, Error?) -> Void {
        return { result, error in
            out(result?.bestTranscription.formattedString, result?.isFinal ?? false, error != nil)
        }
    }

    private func restartSentenceTimer() {
        sentenceTimer?.invalidate()
        let myTurn = turn
        sentenceTimer = Timer.scheduledTimer(withTimeInterval: endOfSentence, repeats: false) { [weak self] _ in
            guard let self, self.turn == myTurn, self.phase == .listening else { return }
            self.endSentence()
        }
    }

    private func stopListening() {
        sentenceTimer?.invalidate()
        giveUpTimer?.invalidate()
        sentenceTimer = nil
        giveUpTimer = nil
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        task?.cancel()
        request = nil
        task = nil
        level = 0
    }

    /// Nothing was said: stop listening and wait for a tap.
    private func quiet() {
        stop()
    }

    // MARK: - Asking and answering

    private func endSentence() {
        let question = heard.trimmingCharacters(in: .whitespacesAndNewlines)
        stopListening()
        turn += 1
        guard !question.isEmpty else { return quiet() }

        phase = .thinking
        answer = ""
        let goodbye = isGoodbye(question)
        let myTurn = turn
        asking = Task { [weak self] in
            do {
                let reply = try await MervClient.ask(question)
                await MainActor.run { self?.answered(reply, goodbye: goodbye, turn: myTurn) }
            } catch is CancellationError {
                return
            } catch {
                let text = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
                await MainActor.run { self?.failSpoken(text, turn: myTurn) }
            }
        }
    }

    private func answered(_ reply: AskReply, goodbye: Bool, turn myTurn: Int) {
        guard turn == myTurn, phase == .thinking else { return }
        answer = reply.say
        var openAfter: URL?
        if let s = reply.url, !s.isEmpty, let u = URL(string: s) { openAfter = u }
        let keepGoing = !goodbye && openAfter == nil
        speak(reply.say) { [weak self] in
            guard let self else { return }
            if let openAfter {
                // One of the user's Shortcuts: hand over to it.
                UIApplication.shared.open(openAfter)
                self.stop()
            } else if keepGoing {
                self.listen()
            } else {
                self.stop()
            }
        }
    }

    /// Say what went wrong, then stop.
    private func failSpoken(_ text: String, turn myTurn: Int) {
        guard turn == myTurn else { return }
        answer = text
        speak(text) { [weak self] in self?.fail(text) }
    }

    private func speak(_ text: String, then: @escaping () -> Void) {
        do { try configureSession() } catch {}
        afterSpeaking = then
        phase = .speaking
        let u = AVSpeechUtterance(string: text)
        u.voice = VoiceMode.bestVoice(for: CoreSettings.shared.language.rawValue)
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 1.02
        synth.speak(u)
    }

    private func finishedSpeaking() {
        guard phase == .speaking, let next = afterSpeaking else { return }
        afterSpeaking = nil
        // A breath before listening, so the end of his own voice isn't heard.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: next)
    }

    /// The best installed voice: Premium, then Enhanced, then any. Better
    /// voices: Settings → Accessibility → Spoken Content → Voices.
    private static func bestVoice(for language: String) -> AVSpeechSynthesisVoice? {
        let prefix = String(language.prefix(2))
        let voices = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix(prefix) }
        let exact = voices.filter { $0.language == language }
        for pool in [exact, voices] {
            if let v = pool.first(where: { $0.quality == .premium }) ?? pool.first(where: { $0.quality == .enhanced }) {
                return v
            }
        }
        return AVSpeechSynthesisVoice(language: language) ?? voices.first
    }

    private func fail(_ text: String) {
        stopListening()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        phase = .failed(text)
    }

    @objc private func interrupted(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
        // A phone call, an alarm: let it have the microphone.
        DispatchQueue.main.async { [weak self] in self?.stop() }
    }
}

/// AVSpeechSynthesizer's delegate, kept apart so it has no actor of its own.
final class SpeechDone: NSObject, AVSpeechSynthesizerDelegate {
    var onFinish: (() -> Void)?

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        onFinish?()
    }
}
