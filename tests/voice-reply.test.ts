import { afterEach, expect, it, vi } from 'vitest';
import { useStore } from '../src/renderer/src/store';
import { watchVoiceReply } from '../src/renderer/src/voice/reply';

const set = (patch: Record<string, unknown>) => useStore.setState(patch as never);
afterEach(() => vi.useRealTimers());

it('discards a reply when a second user message precedes completion', () => {
  const original = useStore.getState();
  set({ activeId: 'focus', transcripts: { focus: [] } });
  const done = vi.fn();
  const cleanup = watchVoiceReply({ target: 'session', sessionId: 'focus' }, 'question', done);
  try {
    set({ transcripts: { focus: [
      { id: 'first', kind: 'user', text: 'question' },
      { id: 'next', kind: 'user', text: 'another question' },
      { id: 'answer', kind: 'assistant', text: 'unrelated' },
      { id: 'end', kind: 'turn', status: 'completed' }
    ] } });
    expect(done).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledWith(null);
  } finally {
    cleanup();
    set({ activeId: original.activeId, transcripts: original.transcripts });
  }
});

it('waits for the new user prompt and completed final assistant turn, ignoring tools and old text', () => {
  vi.useFakeTimers();
  const original = useStore.getState();
  const prompt = 'voice follow-up';
  set({ activeId: 'voice-session', transcripts: { 'voice-session': [{ id: 'old', kind: 'assistant', ts: 1, text: 'old answer' }] } });
  const done = vi.fn();
  const cleanup = watchVoiceReply({ target: 'session', sessionId: 'voice-session' }, prompt, done);
  set({ transcripts: { 'voice-session': [
    { id: 'old', kind: 'assistant', ts: 1, text: 'old answer' },
    { id: 'u1', kind: 'user', ts: 2, text: prompt },
    { id: 'tool', kind: 'tool', ts: 3, name: 'search', status: 'done' },
    { id: 'a1', kind: 'assistant', ts: 4, text: 'answer', streaming: true }
  ] } });
  expect(done).not.toHaveBeenCalled();
  set({ transcripts: { 'voice-session': [
    { id: 'old', kind: 'assistant', ts: 1, text: 'old answer' },
    { id: 'u1', kind: 'user', ts: 2, text: prompt },
    { id: 'tool', kind: 'tool', ts: 3, name: 'search', status: 'done' },
    { id: 'a1', kind: 'assistant', ts: 4, text: 'answer' },
    { id: 't1', kind: 'turn', ts: 5, status: 'completed' }
  ] } });
  expect(done).toHaveBeenCalledOnce();
  expect(done).toHaveBeenCalledWith('answer');
  cleanup();
  set({ activeId: original.activeId, transcripts: original.transcripts });
});
