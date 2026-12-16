import { beforeEach, expect, it, vi } from 'vitest';
import { createHandlerRegistry, type HandlerDeps } from '../src/main/handlers';
import { DEFAULT_DICTATION } from '../src/shared/dictation';
import type { LiveSink } from '../src/main/dictation/live-engine';

const { apple, realtime } = vi.hoisted(() => ({ apple: vi.fn(), realtime: vi.fn() }));
vi.mock('../src/main/dictation/apple', () => ({ startApple: apple }));
vi.mock('../src/main/dictation/realtime', () => ({ startRealtime: realtime }));
const id = '21833f23-7d98-4c6f-9996-361054ca2d65';
const readKey = vi.fn(async () => 'test-only-secret');
const local = { transcribe: vi.fn(async () => 'local result') };
function fixture(live: 'apple' | 'openai' | 'whisper' | undefined, baseUrl = 'https://api.openai.com/v1') {
  const config = {
    dictation: { ...DEFAULT_DICTATION, live, cloud: { provider: 'openai', model: '' } },
    providers: [{ id: 'openai', kind: 'openai', baseUrl, enabled: true, name: 'OpenAI', hasApiKey: true }]
  };
  return createHandlerRegistry({ dictation: { local }, runtime: { resource: () => 'test-helper' }, settings: { get: () => config }, secrets: { get: readKey }, log: vi.fn() } as unknown as HandlerDeps);
}
beforeEach(() => { vi.clearAllMocks(); });

it('refuses remote and agent live audio, invalid identifiers and an engine not selected by the owner', async () => {
  const registry = fixture('apple');
  for (const actor of ['agent', 'user'] as const) {
    await expect(registry.invoke('settings:update', { dictation: { live: 'openai' } }, actor)).rejects.toThrow(/desktop owner/);
    for (const op of ['Start', 'Frame', 'Finish', 'Cancel']) {
      await expect(registry.invoke(`dictation:live${op}`, { id, mode: 'apple' }, actor)).rejects.toThrow(/desktop owner/);
    }
  }
  await expect(registry.invoke('dictation:liveStart', { id: 'bad', mode: 'apple' }, 'desktop')).rejects.toThrow();
  await expect(registry.invoke('dictation:liveStart', { id, mode: 'openai' }, 'desktop')).rejects.toThrow(/Settings/);
  expect(apple).not.toHaveBeenCalled();
  expect(realtime).not.toHaveBeenCalled();
  expect(readKey).not.toHaveBeenCalled();
});

it('keeps Apple audio local, delivers revisions and cancels when the desktop goes away', async () => {
  const registry = fixture('apple');
  const cancel = vi.fn();
  apple.mockImplementationOnce(async (sink: LiveSink) => ({ write: () => sink.preview('hello'), cancel }));
  await registry.invoke('dictation:liveStart', { id, mode: 'apple' }, 'desktop');
  await expect(registry.invoke('dictation:liveFrame', { id, pcm: new Uint8Array(1024) }, 'desktop')).resolves.toEqual({ preview: 'hello' });
  registry.cancelLiveRecording?.();
  expect(cancel).toHaveBeenCalledOnce();
  await expect(registry.invoke('dictation:liveFinish', { id }, 'desktop')).rejects.toThrow(/not active/);
  expect(readKey).not.toHaveBeenCalled();
  expect(realtime).not.toHaveBeenCalled();
});

it('routes live Whisper through the local service even if the saved clip destination is cloud', async () => {
  const registry = fixture('whisper');
  await registry.invoke('dictation:liveStart', { id, mode: 'whisper' }, 'desktop');
  await registry.invoke('dictation:liveFrame', { id, pcm: new Uint8Array(24_000).fill(16) }, 'desktop');
  await expect(registry.invoke('dictation:liveFinish', { id }, 'desktop')).resolves.toEqual({ text: 'local result' });
  expect(local.transcribe).toHaveBeenCalledOnce();
  expect(readKey).not.toHaveBeenCalled();
  expect(realtime).not.toHaveBeenCalled();
});

it('does not forward a custom endpoint credential to OpenAI', async () => {
  const registry = fixture('openai', 'https://example.com/v1');
  await expect(registry.invoke('dictation:liveStart', { id, mode: 'openai' }, 'desktop')).rejects.toThrow(/official OpenAI/);
  expect(readKey).not.toHaveBeenCalled();
  expect(realtime).not.toHaveBeenCalled();
});

it('uses the selected OpenAI key in main, returning only the final text', async () => {
  const registry = fixture('openai');
  realtime.mockResolvedValueOnce({ finish: async () => 'done', cancel: vi.fn() });
  await registry.invoke('dictation:liveStart', { id, mode: 'openai' }, 'desktop');
  expect(realtime).toHaveBeenCalledWith(expect.anything(), 'test-only-secret', '', expect.any(AbortSignal));
  await expect(registry.invoke('dictation:liveFinish', { id }, 'desktop')).resolves.toEqual({ text: 'done' });
});
