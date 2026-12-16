import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { describe, expect, it, vi } from 'vitest';
import { startRealtimeWithTransport } from '../src/main/dictation/realtime';

class MockSocket extends EventEmitter {
  readyState: number = WebSocket.CONNECTING;
  bufferedAmount = 0;
  sent: string[] = [];
  send(value: string) { this.sent.push(value); }
  close() { this.readyState = WebSocket.CLOSED; this.emit('close'); }
  open() { this.readyState = WebSocket.OPEN; this.emit('open'); }
  event(value: object) { this.emit('message', Buffer.from(JSON.stringify(value))); }
}

describe('OpenAI live transcription', () => {
  it('waits for configuration, streams revisions, commits on finish and closes on final text', async () => {
    const socket = new MockSocket();
    const sink = { preview: vi.fn(), fail: vi.fn() };
    const pending = startRealtimeWithTransport(sink, 'private-key', 'en', new AbortController().signal, () => socket);
    socket.open();
    const config = JSON.parse(socket.sent[0]);
    expect(config.type).toBe('session.update');
    expect(config.session).toEqual({ type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: 'gpt-live-transcribe', language: 'en' }, turn_detection: null } } });
    socket.event({ type: 'session.updated' });
    const engine = await pending;
    engine.write(Buffer.from([1, 2]));
    socket.event({ type: 'conversation.item.input_audio_transcription.delta', delta: 'hello' });
    expect(sink.preview).toHaveBeenLastCalledWith('hello');
    const done = engine.finish();
    expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ type: 'input_audio_buffer.commit' });
    socket.event({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'hello there' });
    await expect(done).resolves.toBe('hello there');
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    expect(sink.fail).not.toHaveBeenCalled();
  });

  it('fails closed on provider errors without forwarding provider text', async () => {
    const socket = new MockSocket();
    const sink = { preview: vi.fn(), fail: vi.fn() };
    const pending = startRealtimeWithTransport(sink, 'private-key', '', new AbortController().signal, () => socket);
    socket.open();
    socket.event({ type: 'session.updated' });
    const engine = await pending;
    const completion = engine.finish();
    socket.event({ type: 'conversation.item.input_audio_transcription.failed', error: { message: 'secret provider detail' } });
    await expect(completion).rejects.toThrow('OpenAI live transcription failed.');
    expect(sink.fail.mock.calls[0][0].message).not.toContain('secret provider detail');
  });
});
