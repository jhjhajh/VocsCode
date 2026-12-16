import type { LiveEngine, LiveSink } from './live-engine';

const INPUT_RATE = 24_000;
const OUTPUT_RATE = 16_000;
const MAX_BYTES = INPUT_RATE * 2 * 600;
const PREVIEW_BYTES = INPUT_RATE * 2 * 10;
const THROTTLE_MS = 1_500;

function wav(samples: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + samples.length, 4);
  header.write('WAVE', 8); header.write('fmt ', 12); header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(OUTPUT_RATE, 24);
  header.writeUInt32LE(OUTPUT_RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

/** Resample the complete mono recording with linear interpolation (including frame boundaries). */
function resample(input: Buffer, startByte = 0): Buffer {
  const count = input.length / 2;
  const startSample = startByte / 2;
  const end = startSample + count;
  const outCount = Math.max(0, Math.floor(end * OUTPUT_RATE / INPUT_RATE) - Math.ceil(startSample * OUTPUT_RATE / INPUT_RATE));
  const output = Buffer.alloc(outCount * 2);
  for (let i = 0; i < outCount; i++) {
    const absolute = Math.ceil(startSample * OUTPUT_RATE / INPUT_RATE) + i;
    const position = absolute * INPUT_RATE / OUTPUT_RATE - startSample;
    const left = Math.max(0, Math.min(count - 1, Math.floor(position)));
    const right = Math.min(count - 1, left + 1);
    const fraction = Math.max(0, Math.min(1, position - Math.floor(position)));
    const value = Math.round(input.readInt16LE(left * 2) * (1 - fraction) + input.readInt16LE(right * 2) * fraction);
    output.writeInt16LE(value, i * 2);
  }
  return output;
}

function audible(pcm: Buffer): boolean {
  let energy = 0;
  for (let i = 0; i < pcm.length; i += 2) { const sample = pcm.readInt16LE(i); energy += sample * sample; }
  return pcm.length > 0 && Math.sqrt(energy / (pcm.length / 2)) > 180;
}

export function startWhisper(
  sink: LiveSink,
  transcribe: (wav: Buffer, signal: AbortSignal) => Promise<string>,
  signal: AbortSignal
): LiveEngine {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let closed = false;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let previewAgain = false;
  let currentPreview: Promise<void> | undefined;
  let lastPreviewAt = 0;
  let rejectAbort!: (error: Error) => void;
  const abortPromise = new Promise<never>((_, reject) => { rejectAbort = reject; });
  void abortPromise.catch(() => undefined);
  const abortError = () => new Error('Live dictation was cancelled.');
  const onAbort = () => { closed = true; clearTimeout(previewTimer); rejectAbort(abortError()); };
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });

  const all = () => Buffer.concat(chunks, bytes);
  const preview = async () => {
    previewTimer = undefined;
    if (closed || signal.aborted || inFlight) { previewAgain = true; return; }
    const pcm = all();
    if (!audible(pcm)) return;
    inFlight = true;
    const snapshot = pcm.subarray(Math.max(0, pcm.length - PREVIEW_BYTES));
    try {
      const text = await transcribe(wav(resample(snapshot)), signal);
      if (!closed && !signal.aborted && text.trim()) sink.preview(text.trim());
    } catch (error) {
      if (!closed && !signal.aborted) { closed = true; sink.fail(error instanceof Error ? error : new Error(String(error))); }
    } finally {
      inFlight = false;
      if (previewAgain && !closed) { previewAgain = false; schedulePreview(); }
    }
  };
  const schedulePreview = () => {
    if (closed || previewTimer) return;
    const delay = Math.max(0, THROTTLE_MS - (Date.now() - lastPreviewAt));
    previewTimer = setTimeout(() => { lastPreviewAt = Date.now(); currentPreview = preview(); }, delay);
  };
  return {
    write(pcm) {
      if (closed || signal.aborted) throw abortError();
      if (pcm.length % 2 || bytes + pcm.length > MAX_BYTES) {
        const error = new Error('Live dictation is limited to ten minutes.');
        closed = true; sink.fail(error); throw error;
      }
      if (!pcm.length) return;
      chunks.push(Buffer.from(pcm)); bytes += pcm.length;
      if (inFlight) previewAgain = true;
      else schedulePreview();
    },
    async finish() {
      if (closed || signal.aborted) throw abortError();
      closed = true; clearTimeout(previewTimer);
      await currentPreview;
      if (signal.aborted) throw abortError();
      const operation = transcribe(wav(resample(all())), signal);
      try { return await Promise.race([operation, abortPromise]); }
      finally { signal.removeEventListener('abort', onAbort); }
    },
    cancel() { if (!closed) onAbort(); signal.removeEventListener('abort', onAbort); }
  };
}
