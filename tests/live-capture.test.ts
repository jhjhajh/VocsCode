import { afterEach, describe, expect, it, vi } from 'vitest';
import { startLiveCapture } from '../src/renderer/src/live-capture';

const tracks: Array<{ stop: ReturnType<typeof vi.fn>; listeners: Map<string, () => void> }> = [];
let audioProcess: ((event: AudioProcessingEvent) => void) | null = null;
const close = vi.fn(async () => undefined);

class FakeAudioContext {
  state = 'running';
  destination = {} as AudioDestinationNode;
  constructor(options?: AudioContextOptions) {
    expect(options?.sampleRate).toBe(24_000);
  }
  createMediaStreamSource() { return { connect: vi.fn() }; }
  createScriptProcessor() {
    return {
      connect: vi.fn(), disconnect: vi.fn(),
      get onaudioprocess() { return audioProcess; },
      set onaudioprocess(handler: typeof audioProcess) { audioProcess = handler; }
    };
  }
  close = close;
}

function audio(samples: Float32Array): AudioProcessingEvent {
  return { inputBuffer: { getChannelData: () => samples } } as unknown as AudioProcessingEvent;
}

async function capture() {
  const stop = vi.fn();
  const listeners = new Map<string, () => void>();
  tracks.push({ stop, listeners });
  const getUserMedia = vi.fn(async () => ({
    getTracks: () => [{
      stop,
      addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
      removeEventListener: (name: string) => listeners.delete(name)
    }]
  } as unknown as MediaStream));
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  vi.stubGlobal('AudioContext', FakeAudioContext);
  const onFrame = vi.fn();
  const onError = vi.fn();
  const result = await startLiveCapture('mic-1', onFrame, onError);
  return { result, onFrame, onError, getUserMedia };
}

afterEach(() => {
  vi.unstubAllGlobals();
  tracks.length = 0;
  audioProcess = null;
  close.mockClear();
});

describe('startLiveCapture', () => {
  it('uses the requested device and emits bounded little-endian PCM frames', async () => {
    const { result, onFrame, getUserMedia } = await capture();
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: expect.objectContaining({ deviceId: { exact: 'mic-1' } }) }));
    audioProcess?.(audio(new Float32Array(5000).fill(-1)));
    expect(onFrame).toHaveBeenCalledTimes(2);
    expect(onFrame.mock.calls[0][0]).toHaveLength(4800);
    expect(onFrame.mock.calls[0][0].slice(0, 2)).toEqual(new Uint8Array([0, 128]));
    expect(onFrame.mock.calls[1][0]).toHaveLength(4800);
    expect(result.level()).toBe(1);
    result.cancel();
  });

  it('flushes the tail synchronously on stop and discards it on cancel', async () => {
    const stopped = await capture();
    audioProcess?.(audio(new Float32Array([0.5, -0.5, 1])));
    stopped.result.stop();
    expect(stopped.onFrame).toHaveBeenCalledTimes(1);
    expect(stopped.onFrame.mock.calls[0][0]).toEqual(new Uint8Array([0, 64, 0, 192, 255, 127]));
    expect(stopped.result.level()).toBe(0);

    const canceled = await capture();
    audioProcess?.(audio(new Float32Array([0.25])));
    canceled.result.cancel();
    expect(canceled.onFrame).not.toHaveBeenCalled();
  });

  it('tears down and reports an ended microphone track', async () => {
    const { result, onError } = await capture();
    tracks[0].listeners.get('ended')?.();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'The microphone stopped.' }));
    expect(tracks[0].stop).toHaveBeenCalledTimes(1);
    expect(result.level()).toBe(0);
  });
});
