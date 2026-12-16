# Live voice in Vocs Code

Status: approved for local implementation · 2026-12-16

Today the microphone records a clip and waits until Stop to transcribe it. Show revisable words while speaking, without turning provisional speech into a message or command.

## Settled decisions

1. Support on-device Apple SpeechAnalyzer on compatible Macs and optional OpenAI realtime transcription. Keep existing local Whisper and cloud clip dictation working.
2. Use the desktop's selected microphone and Voice settings. Keep the existing engine selection on upgrade. Do not silently switch providers or send audio to the cloud.
3. Offer an explicit voice command mode separate from dictation. Reuse existing harnesses and app actions rather than controlling the desktop.

Defaults: manual start and stop via microphone or existing shortcut; Escape cancels. No background listening, recording files, auto-send or new runtime packages. OpenAI requires a configured API key, not a presumed ChatGPT subscription entitlement.

## Behaviour and test seams

- **V1 (S1):** With two windows, only the desktop recording owner can supply bounded PCM frames, finish or cancel, and receive revisions. Reject stale events after stop, cancel, timeout, navigation or disposal. Exercise IPC ownership, validation and teardown with fake engines and clocks.
- **V2 (S2):** With installed, supported Apple assets, speech yields provisional and final text locally. Missing assets or unsupported systems give actionable status, never a network transcription. Compile the Swift helper and test a speech fixture where assets permit; exercise failure and cleanup with a fake process. Verify packaged helper discovery.
- **V3 (S3):** With OpenAI selected explicitly, use a main-process authenticated transcription socket, 24 kHz mono PCM and gpt-live-transcribe. Show updates before Stop, commit on Stop, and finish once. Mock the transport to cover failures, late events, cancellation and key isolation. Real API usage requires separate approval.
- **V4 (S4):** Starting from an existing draft, revisions replace the preview rather than duplicating text. Stop inserts final text once without sending. Escape, session switch or error discards provisional text and releases capture. Exercise component tests and Electron dictation/session-view scenarios with synthetic audio and deterministic transcripts; these cannot prove recognition quality or microphone permissions.
- **V5 (S5, lead):** Only in command mode, present a finalized instruction for confirmation before routing it to the active harness or an allowlisted action (open Settings or Git panel). Never execute partials, bypass approvals, or retarget a different session. Verify with fake harness and Electron tests for cancel, confirm and context changes. Run integrated acceptance V1–V5, including existing clip dictation.

## Prior art

Extend DictationControl, VoiceSettings, the desktop dictation service, provider key resolution and existing composer tests. Keep speech revisions transient; harness output continues through SessionEvent.

## Slices

- [x] S1 — shared lifecycle and desktop IPC. Owns `src/shared/`, `src/preload/`, `src/main/handlers/` and session coordinator under `src/main/dictation/`. L0/L1 and affected policy checks.
- [x] S2 after S1 — Apple engine, native helper, packaging and adapter tests. Owns `src/main/dictation/apple*.ts`, native Swift sources and build config. L0/L1 + macOS fixture.
- [x] S3 after S1 — OpenAI engine and transport tests. Owns `src/main/dictation/realtime*.ts`. L0/L1 + simulated socket.
- [x] S4 after S1 — capture, settings, preview and cancellation. Owns `src/renderer/` and dictation component/Electron tests. L0/L1/L2.
- [x] S5 after S2, S3, S4 — engine registration, confirmed commands and integrated acceptance. Lead owns final wiring, docs and end-to-end tests. L0/L1/L2 and applicable L3.

## Out of scope

System-wide automation, external Freefall installation, conversational text-to-speech, Parakeet, always-on listening and changes to fork sync PR #2.
