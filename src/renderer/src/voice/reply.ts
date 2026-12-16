import { useStore } from '../store';
import type { VoiceContext } from './turn';

const REPLY_TIMEOUT_MS = 120_000;

/** Watch one submitted voice prompt and deliver only its newly completed assistant answer. */
export function watchVoiceReply(context: VoiceContext, prompt: string, done: (text: string | null) => void): () => void {
  let finished = false;
  const initial = useStore.getState();
  const oldIds = new Set((context.target === 'session' && context.sessionId
    ? initial.transcripts[context.sessionId] ?? []
    : initial.agent.items).map(item => item.id));
  let unsubscribe = () => {};
  const complete = (text: string | null) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    unsubscribe();
    done(text);
  };
  const timer = setTimeout(() => complete(null), REPLY_TIMEOUT_MS);
  unsubscribe = useStore.subscribe((state, previous) => {
    if (finished) return;
    if (state.activeId !== context.sessionId) return complete(null);
    if (context.target === 'session') {
      if (!context.sessionId) return complete(null);
      if (state.transcripts[context.sessionId] === previous.transcripts[context.sessionId]) return;
      const items = state.transcripts[context.sessionId] ?? [];
      const user = items.find(item => item.kind === 'user' && !oldIds.has(item.id) && item.text === prompt);
      if (!user) return;
      const later = items.slice(items.indexOf(user) + 1);
      const boundary = later.findIndex(item => item.kind === 'user' || item.kind === 'turn');
      const turn = later[boundary];
      if (!turn) return;
      if (turn.kind !== 'turn' || turn.status !== 'completed') return complete(null);
      const replies = later.slice(0, boundary).filter((item): item is Extract<typeof item, { kind: 'assistant' }> => item.kind === 'assistant' && !item.streaming && item.phase !== 'commentary' && item.phase !== 'plan');
      const reply = replies.at(-1);
      complete(reply?.text || null);
    } else {
      if (state.agent === previous.agent) return;
      const items = state.agent.items;
      const userIndex = items.findIndex(item => item.kind === 'user' && !oldIds.has(item.id) && item.text === prompt);
      if (userIndex < 0) return;
      const later = items.slice(userIndex + 1);
      const nextUser = later.findIndex(item => item.kind === 'user');
      const ownMessages = nextUser < 0 ? later : later.slice(0, nextUser);
      if (ownMessages.some(item => item.kind === 'error')) return complete(null);
      if (!state.agent.busy) {
        const replies = ownMessages.filter(item => item.kind === 'assistant');
        complete(replies.at(-1)?.text || null);
      }
    }
  });
  return () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    unsubscribe();
  };
}
