import Foundation
import AVFoundation
import Speech

struct Input: Decodable { let type: String; var pcm: String? }
struct Output: Encodable { let type: String; var text: String?; var message: String? }
func emit(_ type: String, text: String? = nil, message: String? = nil) {
    let data = try! JSONEncoder().encode(Output(type: type, text: text, message: message))
    FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
}

@available(macOS 26.0, *)
func run(locale: Locale) async throws {
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let assetStatus = await AssetInventory.status(forModules: [transcriber])
    guard assetStatus == .installed else {
        throw NSError(domain: "VocsAppleLive", code: 2, userInfo: [NSLocalizedDescriptionKey: assetStatus == .supported || assetStatus == .downloading ? "Apple speech assets for this language are not installed. Install them in macOS Settings → General → Language & Region, then try again." : "Apple SpeechAnalyzer does not support this language on this Mac. Choose another dictation engine."])
    }
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
        throw NSError(domain: "VocsAppleLive", code: 1, userInfo: [NSLocalizedDescriptionKey: "Apple speech assets are not installed for this language. Open Settings → Voice and download the language in macOS settings."])
    }
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
    let resultTask = Task {
        for try await result in transcriber.results {
            emit(result.isFinal ? "final" : "preview", text: String(result.text.characters))
        }
    }
    let analysisTask = Task { try await analyzer.analyzeSequence(stream) }

    while let line = readLine() {
        guard let data = line.data(using: .utf8), let message = try? JSONDecoder().decode(Input.self, from: data) else { continue }
        if message.type == "finish" {
            continuation.finish()
            _ = try await analysisTask.value
            try await analyzer.finalizeAndFinishThroughEndOfInput()
            _ = await resultTask.result
            return
        }
        guard message.type == "audio", let encoded = message.pcm, let bytes = Data(base64Encoded: encoded) else { continue }
        let samples = bytes.withUnsafeBytes { raw in Array(raw.bindMemory(to: Int16.self)) }
        guard !samples.isEmpty,
              let buffer = AVAudioPCMBuffer(pcmFormat: AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true)!, frameCapacity: AVAudioFrameCount(samples.count)) else { continue }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        if let channel = buffer.int16ChannelData?.pointee { samples.withUnsafeBufferPointer { channel.update(from: $0.baseAddress!, count: samples.count) } }
        guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(samples.count) * format.sampleRate / 24_000) + 1),
              let converter = AVAudioConverter(from: buffer.format, to: format) else { continue }
        var supplied = false
        converter.convert(to: converted, error: nil) { _, status in
            if supplied { status.pointee = .noDataNow; return nil }
            supplied = true; status.pointee = .haveData; return buffer
        }
        continuation.yield(AnalyzerInput(buffer: converted))
    }
    continuation.finish()
    _ = try await analysisTask.value
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    _ = await resultTask.result
}

let args = CommandLine.arguments
let localeTag = args.firstIndex(of: "--language").flatMap { args.indices.contains($0 + 1) ? args[$0 + 1] : nil } ?? "en-US"
if #available(macOS 26.0, *) {
    do { try await run(locale: Locale(identifier: localeTag)) }
    catch { emit("error", message: error.localizedDescription); exit(1) }
} else {
    emit("error", message: "Apple SpeechAnalyzer requires macOS 26 or newer. Update macOS or choose another dictation engine."); exit(1)
}
