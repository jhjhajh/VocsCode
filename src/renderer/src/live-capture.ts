import { isWeb } from './api';
import { loadMicrophoneDeviceId } from './microphone-preference';

export const LIVE_CAPTURE_SAMPLE_RATE = 24_000;
const SAMPLES_PER_FRAME = LIVE_CAPTURE_SAMPLE_RATE / 10;

export interface LiveCapture {
  stop(): void;
  cancel(): void;
  level(): number;
}

/** Captures bounded, mono 24 kHz PCM16LE frames from the selected microphone. */
export async function startLiveCapture(
  deviceId: string,
  onFrame: (pcm: Uint8Array) => void,
  onError: (error: Error) => void
): Promise<LiveCapture> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This window cannot use a microphone.');
  let stream: MediaStream;
  try {
    const selectedDevice = isWeb ? '' : deviceId || loadMicrophoneDeviceId();
    stream = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: 1, sampleRate: LIVE_CAPTURE_SAMPLE_RATE, echoCancellation: true,
      noiseSuppression: true, autoGainControl: true,
      ...(selectedDevice ? { deviceId: { exact: selectedDevice } } : {})
    } });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (deviceId && (name === 'NotFoundError' || name === 'OverconstrainedError')) {
      throw new Error('The selected microphone is unavailable. Reconnect it or choose System default in Settings → Sound.');
    }
    throw new Error(`Could not start the microphone: ${(error as Error)?.message ?? String(error)}`);
  }

  let context: AudioContext | undefined;
  let processor: ScriptProcessorNode | undefined;
  let stopped = false;
  let currentLevel = 0;
  const buffered = new Int16Array(SAMPLES_PER_FRAME);
  let bufferedLength = 0;
  const release = () => {
    if (stopped) return;
    stopped = true;
    if (processor) {
      processor.onaudioprocess = null;
      processor.disconnect();
    }
    for (const track of stream.getTracks()) {
      track.removeEventListener('ended', onTrackEnded);
      track.stop();
    }
    if (context && context.state !== 'closed') void context.close();
    currentLevel = 0;
  };
  const fail = (error: Error) => {
    if (stopped) return;
    release();
    onError(error);
  };
  const onTrackEnded = () => fail(new Error('The microphone stopped.'));
  const flush = () => {
    if (bufferedLength === 0) return;
    const pcm = new Uint8Array(bufferedLength * 2);
    const view = new DataView(pcm.buffer);
    for (let i = 0; i < bufferedLength; i++) view.setInt16(i * 2, buffered[i] ?? 0, true);
    bufferedLength = 0;
    onFrame(pcm);
  };

  try {
    context = new AudioContext({ sampleRate: LIVE_CAPTURE_SAMPLE_RATE });
    const source = context.createMediaStreamSource(stream);
    processor = context.createScriptProcessor(1024, 1, 1);
    processor.onaudioprocess = (event) => {
      if (stopped) return;
      try {
        const samples = event.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) {
          const sample = Math.max(-1, Math.min(1, samples[i] ?? 0));
          sum += sample * sample;
          buffered[bufferedLength++] = Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff);
          if (bufferedLength === SAMPLES_PER_FRAME) flush();
        }
        currentLevel = Math.min(1, Math.sqrt(sum / samples.length) * 6);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    };
    for (const track of stream.getTracks()) track.addEventListener('ended', onTrackEnded, { once: true });
    source.connect(processor);
    processor.connect(context.destination);
  } catch (error) {
    release();
    throw error instanceof Error ? error : new Error(String(error));
  }

  return {
    stop: () => {
      if (stopped) return;
      flush();
      release();
    },
    cancel: release,
    level: () => currentLevel
  };
}
