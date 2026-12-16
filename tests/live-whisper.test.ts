import { describe, expect, it, vi } from 'vitest';
import { startWhisper } from '../src/main/dictation/live-whisper';

function pcm(samples: number): Buffer {
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) out.writeInt16LE(i % 2 ? 12000 : -12000, i * 2);
  return out;
}
function samplesFrom(wav: Buffer) { return wav.subarray(44); }

describe('local whisper live engine', () => {
  it('resamples split PCM frames to 16 kHz, emits throttled previews and transcribes full audio at finish', async () => {
    vi.useFakeTimers();
    const sink = { preview: vi.fn(), fail: vi.fn() };
    const infer = vi.fn(async (audio: Buffer) => {
      expect(audio.toString('ascii', 0, 4)).toBe('RIFF');
      expect(audio.readUInt32LE(24)).toBe(16_000);
      return 'words';
    });
    const engine = startWhisper(sink, infer, new AbortController().signal);
    const input = pcm(24_000);
    engine.write(input.subarray(0, 12_000));
    engine.write(input.subarray(12_000));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(sink.preview).toHaveBeenCalledWith('words');
    const result = await engine.finish();
    expect(result).toBe('words');
    expect(infer).toHaveBeenCalledTimes(2);
    expect(samplesFrom(infer.mock.calls[0][0]).length).toBe(16_000 * 2);
    expect(samplesFrom(infer.mock.calls[1][0]).length).toBe(16_000 * 2);
    vi.useRealTimers();
  });

  it('does not infer silence and discards pending previews when canceled', async () => {
    vi.useFakeTimers();
    const sink = { preview: vi.fn(), fail: vi.fn() };
    const infer = vi.fn(async () => 'hallucination');
    const controller = new AbortController();
    const engine = startWhisper(sink, infer, controller.signal);
    engine.write(Buffer.alloc(48_000));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(infer).not.toHaveBeenCalled();
    engine.write(pcm(24_000));
    engine.cancel();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sink.preview).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('coalesces frames arriving during slow inference into one more preview', async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<string>();
    const infer = vi.fn(async () => 'updated').mockReturnValueOnce(first.promise);
    const sink = { preview: vi.fn(), fail: vi.fn() };
    const engine = startWhisper(sink, infer, new AbortController().signal);
    try {
      engine.write(pcm(24_000));
      await vi.advanceTimersByTimeAsync(1500);
      engine.write(pcm(12_000));
      engine.write(pcm(12_000));
      await vi.advanceTimersByTimeAsync(3000);
      expect(infer).toHaveBeenCalledOnce();
      first.resolve('first');
      await vi.advanceTimersByTimeAsync(1500);
      expect(infer).toHaveBeenCalledTimes(2);
      expect(sink.preview).toHaveBeenLastCalledWith('updated');
    } finally { engine.cancel(); vi.useRealTimers(); }
  });

  it('never turns silence into a submitted command, including on release', async () => {
    const infer = vi.fn(async () => 'Show Git');
    const engine = startWhisper({ preview: vi.fn(), fail: vi.fn() }, infer, new AbortController().signal);
    engine.write(Buffer.alloc(48_000));
    await expect(engine.finish()).resolves.toBe('');
    expect(infer).not.toHaveBeenCalled();
  });

  it('enforces ten minutes and reports inference failures', async () => {
    const sink = { preview: vi.fn(), fail: vi.fn() };
    const engine = startWhisper(sink, async () => { throw new Error('inference failed'); }, new AbortController().signal);
    expect(() => engine.write(Buffer.alloc(48_000 * 600 + 2))).toThrow('ten minutes');
    expect(sink.fail).toHaveBeenCalledOnce();
  });
});
