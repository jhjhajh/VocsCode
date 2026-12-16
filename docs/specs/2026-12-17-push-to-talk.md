# Push-to-talk voice assistant

Status: approved for fork implementation · 2026-12-17

Give desktop users a conversation surface independent of the composer mic. Keep existing dictation and its optional confirmed commands intact. Reuse Vox Bot for app-level requests and the current harness for coding.

## Settled decisions

1. Push to talk: hold to capture, release to submit the final utterance once. No always-on mic or automatic silence submission.
2. Extend the existing fork voice branch. Test locally, push to the fork for MacBook testing, no PR.

3. Default to Option + Space on Mac (release either key), F8 on Windows. Allow F8 or button-only in settings. Keep composer dictation separate.
4. Offer near-live Whisper with bounded recent previews and full-take final inference via the existing local server. Never fall back to cloud transcription.

Defaults: desktop app in focus, visible Voice launcher and floating controls, app-wide hold shortcut, optional local spoken replies. Reuse the selected live transcription engine, not clip dictation. Use existing session and project context; sharing selected text is explicit. No new dependencies.

## Behaviour and test seams

- P1 (S1): With a live engine configured, holding the button or shortcut shows listening state, a level indicator and provisional speech. Release stops the microphone before submitting the final text once; key repeat, early release, Escape, blur, session changes, unmount and failures must not leak capture or retarget speech. Fake capture lifecycle tests and Electron key/pointer checks.
- P2 (S2): Show a single destination before recording: Current session for coding and follow-ups, Vox Bot for multi-step app requests. Never deliver to both or silently fall back. Preserve drafts, permission prompts and existing queue semantics. No shell or slash dispatch. Explicitly opted-in, bounded selected text may accompany a prompt, never passwords or automatic screenshots. Test fake IPC and stale target changes.
- P3 (S2): Exact local navigation commands open Git, Changes, Files, Terminal, Usage or Settings without a model request. Stop speaking interrupts audio only; stopping a running coding task is a separate explicit action. Validate navigation and no dispatch for partial or canceled requests.
- P4 (S3): When enabled, speak only the new final reply for a voice turn with an available local system voice. Show waiting, responding and muted states; starting another recording or closing stops playback. Do not read unrelated sessions, approval text or tool output. Test with fake speech and interleaved events.
- P5 (S4, lead): In built Electron, prove press, release, follow-up, cancel, target selection, spoken response interruption and unchanged ordinary dictation with fake devices and loopback or simulated provider replies. Physical mic and paid services remain owner tests.

## Prior art

LiveClient, the composer dictation controls, Vox Bot capability manifest and panel, desktop shortcuts, session event store and existing approvals. See [Vox Bot](../VESTA.md).

## Slices

- [x] S1 — lead: shared turn contract and capture lifecycle (`src/renderer/src/voice/turn.ts`); L0/L1.
- [x] S2 after S1 — actions and target routing (`src/renderer/src/voice/route.ts`); L0/L1.
- [x] S3 after S1 — spoken replies and interruption (`src/renderer/src/voice/playback.ts`); L0/L1.
- [x] S4 after S2 and S3 — lead: launcher, floating controls, shortcut, integration and Electron tests (`src/renderer/src/components/`, `tests/e2e.dictation.test.ts`, docs); L0/L1/L2 and policy checks.

## Out of scope for this iteration

Background system-wide audio capture, other Mac apps, automatic screen/terminal capture, voice approvals, paid cloud TTS, or installing Freefall. A global shortcut outside the app needs a separate macOS permissions decision.
