import WebSocket from 'ws';
import { deferred, type Deferred } from '../util/async';
import type { LiveEngine, LiveSink } from './live-engine';

const ENDPOINT = 'wss://api.openai.com/v1/realtime?intent=transcription';
interface Socket {
  readonly bufferedAmount: number;
  send(value: string): void;
  close(): void;
  on(event: 'open' | 'close' | 'error', listener: () => void): void;
  on(event: 'message', listener: (data: WebSocket.RawData) => void): void;
}

export function startRealtime(sink: LiveSink, apiKey: string, language: string, signal: AbortSignal): Promise<LiveEngine> {
  return startRealtimeWithTransport(sink, apiKey, language, signal, (url, key) =>
    new WebSocket(url, { headers: { Authorization: `Bearer ${key}` }, maxPayload: 1024 * 1024 }));
}

/** One manually committed turn per connection. Never relay a remote error body to the renderer. */
export async function startRealtimeWithTransport(sink: LiveSink, apiKey: string, language: string, signal: AbortSignal,
  factory: (url: string, key: string) => Socket): Promise<LiveEngine> {
  if (!apiKey) throw new Error('An OpenAI API key is required for live transcription.');
  signal.throwIfAborted();
  const failure = () => new Error('OpenAI live transcription failed.');
  let socket: Socket;
  try { socket = factory(ENDPOINT, apiKey); } catch { throw failure(); }
  const ready = deferred<void>();
  let final: Deferred<string> | undefined;
  let closed = false;
  let preview = '';
  let timer = setTimeout(() => fail(new Error('OpenAI did not start live transcription in time.')), 15_000);
  function close() {
    closed = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    socket.close();
  }
  function fail(error: Error, notify = true) {
    if (closed) return;
    close();
    ready.reject(error);
    final?.reject(error);
    if (notify) sink.fail(error);
  }
  function cancel() { fail(new Error('Live transcription cancelled.'), false); }
  function send(event: object) {
    if (closed) return;
    if (socket.bufferedAmount > 2 * 1024 * 1024) return fail(new Error('Live transcription socket buffer is full.'));
    try { socket.send(JSON.stringify(event)); } catch { fail(failure()); }
  }
  signal.addEventListener('abort', cancel, { once: true });
  socket.on('error', () => fail(failure()));
  socket.on('close', () => fail(new Error('OpenAI disconnected during live transcription.')));
  socket.on('open', () => send({
    type: 'session.update',
    session: { type: 'transcription', audio: { input: {
      format: { type: 'audio/pcm', rate: 24000 },
      transcription: { model: 'gpt-live-transcribe', ...(language ? { language } : {}) },
      turn_detection: null
    } } }
  }));
  socket.on('message', raw => {
    if (closed) return;
    let event: { type?: unknown; delta?: unknown; transcript?: unknown };
    try { event = JSON.parse(raw.toString()); } catch { return fail(failure()); }
    if (!event || typeof event.type !== 'string') return fail(failure());
    switch (event.type) {
      case 'session.updated':
        if (!final) clearTimeout(timer);
        ready.resolve();
        break;
      case 'conversation.item.input_audio_transcription.delta':
        if (typeof event.delta !== 'string') return fail(failure());
        preview += event.delta;
        sink.preview(preview);
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (!final || typeof event.transcript !== 'string') return fail(failure());
        close();
        final.resolve(event.transcript);
        break;
      case 'conversation.item.input_audio_transcription.failed':
      case 'error': fail(failure());
    }
  });
  await ready.promise;
  signal.throwIfAborted();
  if (closed) throw failure();
  return {
    write(pcm) {
      if (!final) send({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') });
    },
    finish() {
      if (final) return final.promise;
      if (closed) return Promise.reject(failure());
      final = deferred<string>();
      timer = setTimeout(() => fail(new Error('OpenAI did not finish live transcription in time.')), 30_000);
      send({ type: 'input_audio_buffer.commit' });
      return final.promise;
    },
    cancel
  };
}
