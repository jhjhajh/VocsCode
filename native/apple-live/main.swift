import AVFoundation
import Foundation
import Speech

// The desktop owns the microphone. This process receives only PCM and a language hint.
struct Input: Decodable { let type: String; let pcm: String? }
struct Output: Encodable { let type: String; var text: String?; var message: String? }
func emit(_ type: String, text: String? = nil, message: String? = nil) {
    guard var data = try? JSONEncoder().encode(Output(type: type, text: text, message: message)) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}
func unavailable(_ message: String) -> NSError {
    NSError(domain: "VocsAppleLive", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}

@available(macOS 26.0, *)
func run(language: String) async throws {
    let requested = language.isEmpty ? Locale.current : Locale(identifier: language)
    guard SpeechTranscriber.isAvailable,
          let locale = await SpeechTranscriber.supportedLocale(equivalentTo: requested) else {
        throw unavailable("Apple Speech does not support this language on this Mac. Choose another language or dictation engine.")
    }
    // Do not request downloads or fall back to a network service.
    guard await SpeechTranscriber.installedLocales.contains(where: { $0.identifier == locale.identifier }) else {
        throw unavailable("Apple speech assets for \(locale.identifier) are missing. Install the language in macOS Dictation settings or choose another engine.")
    }
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]),
          let source = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: true),
          let converter = AVAudioConverter(from: source, to: format) else {
        throw unavailable("Apple Speech cannot process microphone audio on this device.")
    }
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingOldest(100))
    let results = Task {
        var stable = ""
        for try await result in transcriber.results {
            let current = stable + String(result.text.characters)
            if result.isFinal { stable = current }
            emit("preview", text: current)
        }
        return stable
    }
    let analysis = Task { try await analyzer.analyzeSequence(stream) }
    // Keep blocking pipe reads off the main actor, which also services Speech callbacks.
    while let line = await Task.detached(operation: { readLine() }).value {
        let message = try JSONDecoder().decode(Input.self, from: Data(line.utf8))
        if message.type == "finish" { break }
        guard message.type == "audio", let encoded = message.pcm, let bytes = Data(base64Encoded: encoded),
              !bytes.isEmpty, bytes.count <= 24000, bytes.count.isMultiple(of: 2),
              let buffer = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: AVAudioFrameCount(bytes.count / 2)),
              let channel = buffer.int16ChannelData?.pointee else { throw unavailable("Invalid microphone audio.") }
        buffer.frameLength = buffer.frameCapacity
        bytes.copyBytes(to: UnsafeMutableRawBufferPointer(start: channel, count: bytes.count))
        let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * format.sampleRate / source.sampleRate)) + 32
        guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { throw unavailable("Cannot allocate audio buffer.") }
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: converted, error: &error) { _, state in
            if supplied { state.pointee = .noDataNow; return nil }
            supplied = true
            state.pointee = .haveData
            return buffer
        }
        if let error { throw error }
        if status == .error { throw unavailable("Cannot convert microphone audio.") }
        if converted.frameLength > 0, case .dropped = continuation.yield(AnalyzerInput(buffer: converted)) {
            throw unavailable("Apple Speech cannot keep up with this recording.")
        }
    }
    continuation.finish()
    _ = try await analysis.value
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    emit("final", text: try await results.value)
}

if #available(macOS 26.0, *) {
    do { try await run(language: CommandLine.arguments.dropFirst(2).first ?? "") }
    catch { emit("error", message: error.localizedDescription); exit(1) }
} else {
    emit("error", message: "Apple Speech requires macOS 26 or newer. Choose another dictation engine.")
    exit(1)
}
