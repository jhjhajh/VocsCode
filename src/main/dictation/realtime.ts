import WebSocket from 'ws';
import type { LiveEngine, LiveSink } from './live-engine';

const URL = 'wss://api.openai.com/v1/realtime?intent=transcription';
const START_TIMEOUT_MS = 15_000;
const FINISH_TIMEOUT_MS = 30_000;
const MAX_FRAME_BYTES = 64 * 1024;
const MAX_QUEUE_BYTES = 1024 * 1024;
const MAX_SOCKET_BUFFER_BYTES = 2 * 1024 * 1024;
type Socket = Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'send' | 'close' | 'on' | 'once' | 'removeListener'>;
export type RealtimeSocketFactory = (url: string, key: string) => Socket;
const makeSocket: RealtimeSocketFactory = (url, key) => new WebSocket(url, { headers: { Authorization: `Bearer ${key}` } });

export async function startRealtime(sink: LiveSink, apiKey: string, language: string, signal: AbortSignal): Promise<LiveEngine> {
  return connectRealtime(sink, apiKey, language, signal, makeSocket);
}

/** Transport-injected seam for protocol tests; production always uses the fixed OpenAI endpoint. */
export async function startRealtimeWithTransport(sink: LiveSink, apiKey: string, language: string, signal: AbortSignal, factory: RealtimeSocketFactory): Promise<LiveEngine> {
  return connectRealtime(sink, apiKey, language, signal, factory);
}

async function connectRealtime(sink: LiveSink, apiKey: string, language: string, signal: AbortSignal, factory: RealtimeSocketFactory): Promise<LiveEngine> {
  if (!apiKey) throw new Error('An OpenAI API key is required for live transcription.');
  if (signal.aborted) throw new Error('Live transcription cancelled.');
  const socket = factory(URL, apiKey);
  let closed = false;
  let ready = false;
  let finishing = false;
  let terminalError: Error | undefined;
  let queued: Buffer[] = [];
  let queuedBytes = 0;
  let transcript = '';
  let finishTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveStart!: () => void;
  let rejectStart!: (error: Error) => void;
  let resolveFinish!: (text: string) => void;
  let rejectFinish!: (error: Error) => void;
  let finishPromise: Promise<string> | undefined;
  const startPromise = new Promise<void>((resolve, reject) => { resolveStart = resolve; rejectStart = reject; });
  // An attached rejection observer ensures a disconnect before finish cannot become unhandled.
  void startPromise.catch(() => undefined);
  let startTimer: ReturnType<typeof setTimeout>;
  const removeAbort = () => signal.removeEventListener('abort', onAbort);
  const cleanup = () => { clearTimeout(startTimer); if (finishTimer) clearTimeout(finishTimer); removeAbort(); queued = []; queuedBytes = 0; };
  const terminate = (error: Error, notify: boolean) => {
    if (closed) return;
    closed = true;
    terminalError = error;
    cleanup();
    try { socket.close(); } catch { /* already closed */ }
    rejectStart(error);
    if (finishPromise) rejectFinish(error);
    if (notify) sink.fail(error);
  };
  const genericFailure = () => new Error('OpenAI live transcription failed.');
  const send = (value: object) => {
    if (closed || socket.bufferedAmount > MAX_SOCKET_BUFFER_BYTES) throw new Error('Live transcription socket buffer is full.');
    socket.send(JSON.stringify(value));
  };
  const flush = () => {
    while (!closed && ready && socket.readyState === WebSocket.OPEN && queued.length) {
      if (socket.bufferedAmount > MAX_SOCKET_BUFFER_BYTES) return terminate(new Error('Live transcription socket buffer is full.'), true);
      const frame = queued.shift()!;
      queuedBytes -= frame.length;
      send({ type: 'input_audio_buffer.append', audio: frame.toString('base64') });
    }
  };
  const onAbort = () => terminate(new Error('Live transcription cancelled.'), false);
  signal.addEventListener('abort', onAbort, { once: true });
  startTimer = setTimeout(() => terminate(new Error('OpenAI did not start live transcription in time.'), true), START_TIMEOUT_MS);
  socket.on('open', () => {
    if (closed) return;
    try {
      send({ type: 'transcription_session.update', session: { type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: 'gpt-live-transcribe', ...(language ? { language } : {}) }, turn_detection: null } } } });
    } catch { terminate(genericFailure(), true); }
  });
  socket.on('message', (raw: WebSocket.RawData) => {
    if (closed) return;
    let event: { type?: string; delta?: string; transcript?: string };
    try { event = JSON.parse(raw.toString()) as typeof event; } catch { return terminate(genericFailure(), true); }
    if (event.type === 'transcription_session.updated') {
      ready = true;
      clearTimeout(startTimer);
      resolveStart();
      flush();
    } else if (event.type === 'conversation.item.input_audio_transcription.delta') {
      transcript += event.delta ?? '';
      sink.preview(transcript);
    } else if (event.type === 'conversation.item.input_audio_transcription.completed') {
      transcript = event.transcript ?? transcript;
      sink.preview(transcript);
      if (finishing) {
        closed = true;
        cleanup();
        try { socket.close(); } catch { /* already closing */ }
        resolveFinish(transcript);
      }
    } else if (event.type === 'conversation.item.input_audio_transcription.failed' || event.type === 'error') terminate(genericFailure(), true);
  });
  socket.on('error', () => terminate(genericFailure(), true));
  socket.on('close', () => { if (!closed) terminate(new Error('OpenAI disconnected during live transcription.'), true); });
  try { await startPromise; } catch (error) { throw error; }
  if (signal.aborted || closed) throw terminalError ?? new Error('Live transcription cancelled.');
  return {
    write(pcm: Buffer) {
      if (closed || finishing || !pcm.length) return;
      if (pcm.length > MAX_FRAME_BYTES || queuedBytes + pcm.length > MAX_QUEUE_BYTES) return terminate(new Error('Live transcription audio queue is full.'), true);
      const copy = Buffer.from(pcm);
      if (ready && queued.length === 0) {
        try { send({ type: 'input_audio_buffer.append', audio: copy.toString('base64') }); }
        catch { terminate(genericFailure(), true); }
      } else { queued.push(copy); queuedBytes += copy.length; }
    },
    finish() {
      if (closed) return Promise.reject(terminalError ?? new Error('Live transcription is closed.'));
      if (finishPromise) return finishPromise;
      finishing = true;
      finishPromise = new Promise<string>((resolve, reject) => { resolveFinish = resolve; rejectFinish = reject; });
      // Ensure errors before caller awaits still have a rejection observer.
      void finishPromise.catch(() => undefined);
      finishTimer = setTimeout(() => terminate(new Error('OpenAI did not finish live transcription in time.'), true), FINISH_TIMEOUT_MS);
      flush();
      try { send({ type: 'input_audio_buffer.commit' }); }
      catch { terminate(genericFailure(), true); }
      return finishPromise;
    },
    cancel: onAbort
  };
}
