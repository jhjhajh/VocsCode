import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoicePlayback } from '../src/renderer/src/voice/playback';

class FakeUtterance {
  voice: SpeechSynthesisVoice | null = null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: SpeechSynthesisErrorEvent) => void) | null = null;
  constructor(readonly text: string) {}
}

function speechHarness(voices: SpeechSynthesisVoice[] = []) {
  let changed: (() => void) | undefined;
  const utterances: FakeUtterance[] = [];
  const synthesis = {
    cancel: vi.fn(),
    speak: vi.fn((utterance: FakeUtterance) => utterances.push(utterance)),
    getVoices: vi.fn(() => voices),
    addEventListener: vi.fn((_name: string, listener: () => void) => { changed = listener; }),
    removeEventListener: vi.fn(() => { changed = undefined; })
  };
  vi.stubGlobal('window', { speechSynthesis: synthesis });
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  return {
    synthesis,
    utterances,
    setVoices(next: SpeechSynthesisVoice[]) { voices = next; },
    voicesChanged() { changed?.(); }
  };
}

const localVoice = { name: 'Local', localService: true } as SpeechSynthesisVoice;
const remoteVoice = { name: 'Remote', localService: false } as SpeechSynthesisVoice;

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('VoicePlayback', () => {
  it('does not play stale audio if no local voice arrives by the deadline', () => {
    vi.useFakeTimers();
    const harness = speechHarness([remoteVoice]);
    const onError = vi.fn();
    const playback = new VoicePlayback(vi.fn(), onError);
    playback.speak('This should expire.');
    vi.advanceTimersByTime(5001);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('No local speech voice'));
    harness.setVoices([localVoice]);
    harness.voicesChanged();
    expect(harness.synthesis.speak).not.toHaveBeenCalled();
  });

  it('waits for locally installed voices and skips code and URLs', () => {
    const harness = speechHarness([remoteVoice]);
    const playback = new VoicePlayback(vi.fn(), vi.fn());
    playback.speak('Hello ```secret code``` see https://example.com world');
    expect(harness.synthesis.speak).not.toHaveBeenCalled();

    harness.setVoices([remoteVoice, localVoice]);
    harness.voicesChanged();
    expect(harness.utterances).toHaveLength(1);
    expect(harness.utterances[0].text).toBe('Hello see world');
    expect(harness.utterances[0].voice).toBe(localVoice);
  });

  it('reports speaking transitions and suppresses callbacks from interrupted speech', () => {
    const harness = speechHarness([localVoice]);
    const onSpeaking = vi.fn();
    const onError = vi.fn();
    const playback = new VoicePlayback(onSpeaking, onError);
    playback.speak('First reply');
    const first = harness.utterances[0];
    first.onstart?.();
    expect(onSpeaking).toHaveBeenLastCalledWith(true);

    playback.speak('Next reply');
    const next = harness.utterances[1];
    first.onerror?.({ error: 'interrupted' } as SpeechSynthesisErrorEvent);
    first.onend?.();
    expect(onError).not.toHaveBeenCalled();
    expect(onSpeaking).toHaveBeenLastCalledWith(false);
    expect(harness.synthesis.cancel).toHaveBeenCalled();
    next.onstart?.();
    next.onend?.();
    expect(onSpeaking.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it('bounds text and stops pending playback without speaking later', () => {
    const harness = speechHarness();
    const playback = new VoicePlayback(vi.fn(), vi.fn());
    playback.speak('x'.repeat(1000));
    playback.stop();
    harness.setVoices([localVoice]);
    harness.voicesChanged();
    expect(harness.synthesis.speak).not.toHaveBeenCalled();
    expect(harness.synthesis.cancel).toHaveBeenCalled();
  });

  it('reports synthesis errors and never treats a remote-only voice as usable', () => {
    const harness = speechHarness([remoteVoice]);
    const onError = vi.fn();
    const playback = new VoicePlayback(vi.fn(), onError);
    playback.speak('Reply');
    expect(harness.synthesis.speak).not.toHaveBeenCalled();
    harness.setVoices([localVoice]);
    harness.voicesChanged();
    harness.utterances[0].onerror?.({ error: 'synthesis-failed' } as SpeechSynthesisErrorEvent);
    expect(onError).toHaveBeenCalledWith('Speech playback failed: synthesis-failed.');
  });
});
