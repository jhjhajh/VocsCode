import type { LiveMode } from '../../shared/dictation';
import { invoke } from './api';
import { startLiveCapture } from './live-capture';
import { loadMicrophoneDeviceId } from './microphone-preference';
import { useStore } from './store';

export interface LiveClient {
  finish(): Promise<string>;
  cancel(): void;
  level(): number;
}

/** Serialize frame delivery so a slow host cannot reorder revisions or accumulate unbounded audio. */
export async function startLiveClient(mode: LiveMode, signal: AbortSignal, preview: (text: string) => void, fail: (error: unknown) => void): Promise<LiveClient> {
  const id = crypto.randomUUID();
  let capture: Awaited<ReturnType<typeof startLiveCapture>> | undefined;
  let closed = false;
  let pending = 0;
  let queue = Promise.resolve();
  const cancel = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', cancel);
    capture?.cancel();
    void invoke('dictation:liveCancel', { id }).catch(() => {
      useStore.getState().toast('Microphone stopped, but the transcription service did not confirm cancellation.', 'error');
    });
  };
  const error = (reason: unknown) => {
    if (closed) return;
    cancel();
    fail(reason);
  };
  const frame = (pcm: Uint8Array) => {
    if (closed) return;
    if (++pending > 24) return error(new Error('Live transcription cannot keep up. Try a shorter recording.'));
    queue = queue.then(async () => {
      if (closed) return;
      const result = await invoke('dictation:liveFrame', { id, pcm });
      pending--;
      if (!closed) preview(result.preview);
    }).catch(error);
  };
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await invoke('dictation:liveStart', { id, mode });
    signal.throwIfAborted();
    capture = await startLiveCapture(loadMicrophoneDeviceId(), frame, error);
    if (closed) {
      capture.cancel();
      throw new Error('Live recording was cancelled.');
    }
    return {
      cancel,
      level: capture.level,
      async finish() {
        try {
          capture?.stop();
          await queue;
          if (closed) return '';
          const result = await invoke('dictation:liveFinish', { id });
          if (closed) return '';
          closed = true;
          signal.removeEventListener('abort', cancel);
          return result.text;
        } finally { cancel(); }
      }
    };
  } catch (reason) {
    cancel();
    throw reason;
  }
}
