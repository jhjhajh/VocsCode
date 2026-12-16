import { describe, expect, it, vi } from 'vitest';
import { LiveRecording } from '../src/main/dictation/live-recording';
import type { LiveEngine, LiveSink } from '../src/main/dictation/live-engine';
import { normalizeDictationSettings } from '../src/main/settings';

const id = 'fc43a790-9c55-47ea-a91f-a471820df080';
const other = '9b64e454-3341-4bfe-a87a-0a45354fba4d';
const pcm = new Uint8Array(4800);
function fixture() {
  const engine = { write: vi.fn(), finish: vi.fn(async () => 'hello'), cancel: vi.fn() };
  let sink!: LiveSink;
  const recording = new LiveRecording(async (_mode, output) => { sink = output; return engine; });
  return { recording, engine, output: () => sink };
}

describe('live dictation lifecycle', () => {
  it('only enables a recognized opt-in engine', () => {
    for (const live of ['apple', 'openai']) expect(normalizeDictationSettings({ live }).live).toBe(live);
    for (const live of ['cloud', true, undefined]) expect(normalizeDictationSettings({ live }).live).toBeUndefined();
  });
  it('binds one recording, refuses stale audio, and replaces rather than appends previews', async () => {
    const { recording, engine, output } = fixture();
    await recording.start(id, 'apple');
    await expect(recording.start(other, 'apple')).rejects.toThrow(/already/);
    expect(() => recording.frame(other, pcm)).toThrow();
    for (const invalid of [new Uint8Array(), new Uint8Array(3), new Uint8Array(24002)]) expect(() => recording.frame(id, invalid)).toThrow();
    expect(engine.write).not.toHaveBeenCalled();
    output().preview('hell');
    expect(recording.frame(id, pcm)).toEqual({ preview: 'hell' });
    output().preview('hello');
    expect(recording.frame(id, pcm)).toEqual({ preview: 'hello' });
    const result = recording.finish(id);
    await expect(recording.finish(id)).rejects.toThrow();
    await expect(result).resolves.toEqual({ text: 'hello' });
    expect(engine.finish).toHaveBeenCalledTimes(1);
    expect(() => recording.frame(id, pcm)).toThrow();
  });
  it('cancels while starting and discards a late engine without affecting the next recording', async () => {
    const deferred = Promise.withResolvers<LiveEngine>();
    const { engine } = fixture();
    const recording = new LiveRecording(async () => deferred.promise);
    const pending = recording.start(id, 'apple');
    recording.cancel(id);
    deferred.resolve(engine);
    await expect(pending).rejects.toThrow();
    expect(engine.cancel).toHaveBeenCalledOnce();
    await recording.start(other, 'apple');
    recording.cancel(id);
    expect(recording.frame(other, pcm)).toEqual({ preview: '' });
    recording.dispose();
  });
  it('fails closed on engine error, cancel during finish and idle timeout', async () => {
    vi.useFakeTimers();
    try {
      const { recording, engine, output } = fixture();
      await recording.start(id, 'apple');
      output().fail(new Error('speech unavailable'));
      expect(() => recording.frame(id, pcm)).toThrow(/speech unavailable/);
      await recording.start(other, 'apple');
      const pending = recording.finish(other);
      recording.cancel(other);
      await expect(pending).rejects.toThrow();
      await recording.start(id, 'apple');
      vi.advanceTimersByTime(61_000);
      expect(() => recording.frame(id, pcm)).toThrow();
      expect(engine.cancel).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });
});
