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
  let timer: ReturnType<typeof setTimeout>;
  const complete = (text: string | null) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    unsubscribe();
    done(text);
  };
  unsubscribe = useStore.subscribe(state => {
    if (finished) return;
    if (context.target === 'session') {
      if (!context.sessionId || state.activeId !== context.sessionId) return complete(null);
      const items = state.transcripts[context.sessionId] ?? [];
      const user = items.find(item => item.kind === 'user' && !oldIds.has(item.id) && 'text' in item && item.text === prompt);
      if (!user) return;
      const later = items.slice(items.indexOf(user) + 1);
      const boundary = later.findIndex(item => item.kind === 'user' || item.kind === 'turn');
      const turn = boundary >= 0 && later[boundary].kind === 'turn' ? later[boundary] : undefined;
      if (!turn) return;
      if (turn.status !== 'completed') return complete(null);
      const replies = later.slice(0, boundary).filter((item): item is Extract<typeof item, { kind: 'assistant' }> => item.kind === 'assistant' && !item.streaming && item.phase !== 'commentary' && item.phase !== 'plan');
      const reply = replies.at(-1);
      complete(reply?.text || null);
    } else {
      const items = state.agent.items;
      const userIndex = items.findIndex(item => item.kind === 'user' && !oldIds.has(item.id) && 'text' in item && item.text === prompt);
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
  timer = setTimeout(() => complete(null), REPLY_TIMEOUT_MS);
  return () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    unsubscribe();
  };
}
