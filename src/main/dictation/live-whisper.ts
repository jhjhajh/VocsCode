import type { LiveEngine, LiveSink } from './live-engine';

const BYTES_PER_SECOND = 24_000 * 2;
const PREVIEW_BYTES = BYTES_PER_SECOND * 10;
const PREVIEW_MS = 1500;

/** Mix each group of three 24 kHz samples into two 16 kHz samples, including across frame boundaries. */
function whisperWav(pcm: Buffer): Buffer {
  const pairs = Math.floor(pcm.length / 6);
  const out = Buffer.alloc(44 + pairs * 4);
  out.write('RIFF', 0); out.writeUInt32LE(out.length - 8, 4);
  out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(16_000, 24);
  out.writeUInt32LE(32_000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(out.length - 44, 40);
  for (let i = 0; i < pairs; i++) {
    const middle = pcm.readInt16LE(6 * i + 2);
    out.writeInt16LE(Math.round((2 * pcm.readInt16LE(6 * i) + middle) / 3), 44 + 4 * i);
    out.writeInt16LE(Math.round((2 * pcm.readInt16LE(6 * i + 4) + middle) / 3), 46 + 4 * i);
  }
  return out;
}

function audible(pcm: Buffer): boolean {
  let energy = 0;
  for (let i = 0; i < pcm.length; i += 2) energy += pcm.readInt16LE(i) ** 2;
  return pcm.length > 0 && Math.sqrt(energy / (pcm.length / 2)) > 180;
}

/** Whisper's server accepts files, not streams. Preview only recent audio, then decode the whole take once. */
export function startWhisper(
  sink: LiveSink,
  transcribe: (wav: Buffer, signal: AbortSignal) => Promise<string>,
  signal: AbortSignal
): LiveEngine {
  const chunks: Buffer[] = [];
  const controller = new AbortController();
  let bytes = 0;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let heard = false;
  const cancel = () => {
    signal.removeEventListener('abort', cancel);
    closed = true;
    clearTimeout(timer);
    chunks.length = 0;
    controller.abort();
  };
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });

  async function preview() {
    if (!heard || closed) return;
    // Copy only the tail. No full-recording reallocation on each preview.
    let index = chunks.length;
    let length = 0;
    while (index > 0 && length < PREVIEW_BYTES) length += chunks[--index]?.length ?? 0;
    const pcm = Buffer.concat(chunks.slice(index), length).subarray(-PREVIEW_BYTES);
    if (!audible(pcm)) return;
    try {
      const text = await transcribe(whisperWav(pcm), controller.signal);
      if (!closed && text.trim()) sink.preview(text.trim());
    } catch (error) {
      if (!closed) {
        cancel();
        sink.fail(error instanceof Error ? error : new Error('Local preview failed.'));
      }
    }
  }
  function schedulePreview() {
    if (closed || timer || running) return;
    timer = setTimeout(() => {
      timer = undefined;
      const through = bytes;
      running = preview().finally(() => {
        running = undefined;
        if (bytes > through) schedulePreview();
      });
    }, PREVIEW_MS);
  }
  return {
    write(pcm) {
      if (closed) throw new Error('Local recording ended.');
      if (pcm.length % 2 || bytes + pcm.length > BYTES_PER_SECOND * 600) {
        const error = new Error('Live dictation is limited to ten minutes of PCM16.');
        cancel(); sink.fail(error); throw error;
      }
      if (!pcm.length) return;
      chunks.push(pcm);
      bytes += pcm.length;
      heard ||= audible(pcm);
      schedulePreview();
    },
    async finish() {
      if (closed) throw new Error('Local recording ended.');
      closed = true;
      clearTimeout(timer);
      try {
        if (!heard || bytes < BYTES_PER_SECOND / 5) return '';
        await running;
        controller.signal.throwIfAborted();
        const text = await transcribe(whisperWav(Buffer.concat(chunks, bytes)), controller.signal);
        controller.signal.throwIfAborted();
        return text;
      } finally { cancel(); }
    },
    cancel
  };
}
