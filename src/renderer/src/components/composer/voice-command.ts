import type { SessionMeta } from '../../../../shared/types';
import { invoke, invokeErrorMessage } from '../../api';
import { openSettings } from '../../settings-nav';
import { useStore } from '../../store';
import { askConfirm } from '../ui';

/** Only finalized speech from explicit command mode reaches this path. Never parse it as shell input. */
export async function confirmVoiceCommand(session: SessionMeta, speech: string, mounted: () => boolean): Promise<void> {
  const text = speech.trim();
  const current = () => {
    const state = useStore.getState();
    const active = state.sessions.find(item => item.id === session.id);
    if (!mounted() || state.view !== 'chat' || state.activeId !== session.id || state.archiving[session.id] ||
        !active || active.config.harness !== session.config.harness) return undefined;
    return active;
  };
  if (!text || !current()) return;
  if (/^[!/]/.test(text)) {
    useStore.getState().toast('Type shell and slash commands in the composer instead.', 'info');
    return;
  }
  const phrase = text.toLowerCase().replace(/[.!?]+$/, '');
  const settings = /^(open|show) (voice )?settings$/.test(phrase);
  const git = /^(open|show) (the )?git( panel)?$/.test(phrase);
  const label = settings ? 'Open Voice settings' : git ? 'Open Git panel' : 'Send to session';
  let changed = false;
  const unsubscribe = useStore.subscribe(() => { if (!current()) changed = true; });
  try {
    const confirmed = await askConfirm({ title: `${label}?`, body: `${session.title} — “${text}”`, confirmLabel: label });
    const active = current();
    if (!confirmed || changed || !active) return;
    const state = useStore.getState();
    if (settings) return openSettings('voice');
    if (git) return state.setPanelTab('branches');
    const busy = ['running', 'awaiting', 'starting'].includes(active.status);
    await invoke('sessions:send', { id: session.id, input: { text, mode: busy ? 'queue' : 'now' } });
    state.pushComposerHistory(session.id, text);
  } catch (error) {
    useStore.getState().toast(invokeErrorMessage(error), 'error');
  } finally { unsubscribe(); }
}
