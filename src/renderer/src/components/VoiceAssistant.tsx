import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LIVE_LABELS } from '../../../shared/dictation';
import { invokeErrorMessage, isWeb } from '../api';
import { startLiveClient } from '../live-client';
import { openSettings } from '../settings-nav';
import { useActiveSession, useStore } from '../store';
import { VoicePlayback } from '../voice/playback';
import { watchVoiceReply } from '../voice/reply';
import { routeVoice } from '../voice/route';
import { isTalkKey, keyLabel, useTalkKey } from '../voice/shortcut';
import { VoiceTurn, type VoiceContext, type VoicePhase, type VoiceTarget } from '../voice/turn';
import { Icon } from './ui';
import '../styles/voice-assistant.css';

const speechKey = 'vocs.readVoiceReplies';
const labels = { idle: 'Ready', starting: 'Starting microphone…', listening: 'Listening', finishing: 'Finishing…' };
type Press = 'shortcut' | 'button' | number;

/** Only explicit selections in the workspace. Never read input values, clipboard or settings. */
function workspaceSelection(): string {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return '';
  const ancestor = selection.getRangeAt(0).commonAncestorContainer;
  const root = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  if (!root?.closest('.transcript, .file-preview, .file-viewer, .cm-content') || root.closest('input,textarea,[role="dialog"]')) return '';
  return selection.toString().trim().slice(0, 2000);
}

export function VoiceAssistant() {
  const enabled = useStore(s => s.booted && s.settings?.onboardingDone);
  return !isWeb && enabled ? <DesktopVoice /> : null;
}

function DesktopVoice() {
  const session = useActiveSession();
  const mode = useStore(s => s.settings?.dictation?.live);
  const shortcut = useTalkKey();
  const proposal = useStore(s => s.agent.items.some(item => item.kind === 'proposal' && item.proposal.status === 'pending'));
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<VoiceTarget>(session ? 'session' : 'vox');
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [words, setWords] = useState('');
  const [reply, setReply] = useState('');
  const [notice, setNotice] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [readAloud, setReadAloud] = useState(() => localStorage.getItem(speechKey) === 'yes');
  const [selection, setSelection] = useState('');
  const [level, setLevel] = useState(0);
  const owner = useRef<Press | null>(null);
  const turn = useRef<VoiceTurn | null>(null);
  const unwatch = useRef<(() => void) | undefined>(undefined);
  const generation = useRef(0);
  const [player] = useState(() => new VoicePlayback(setSpeaking, setNotice));
  const busy = phase !== 'idle';

  function reset() {
    generation.current++;
    owner.current = null;
    turn.current?.cancel();
    turn.current = null;
    unwatch.current?.();
    unwatch.current = undefined;
    player.stop();
    setWaiting(false);
    setWords('');
    setReply('');
    setNotice('');
  }

  function close() {
    reset();
    setSelection('');
    setOpen(false);
  }

  async function submit(context: VoiceContext, text: string, epoch: number) {
    if (epoch !== generation.current) return;
    setWords(text);
    setSelection('');
    if (/^stop speaking[.!?]?$/i.test(text)) { setNotice('Speech stopped.'); return; }
    let sent = false;
    try {
      const result = await routeVoice(context, text, prompt => {
        if (epoch !== generation.current) throw new Error('Voice turn cancelled.');
        sent = true;
        setWaiting(true);
        unwatch.current = watchVoiceReply(context, prompt, response => {
          if (epoch !== generation.current) return;
          setWaiting(false);
          if (!response) { setNotice('Check the conversation for updates.'); return; }
          setReply(response);
          if (localStorage.getItem(speechKey) === 'yes') player.speak(response);
        });
      });
      if (epoch === generation.current && !sent) setNotice(result);
    } catch (error) {
      if (epoch !== generation.current) return;
      unwatch.current?.();
      setWaiting(false);
      setNotice(invokeErrorMessage(error));
    }
  }

  function press(source: Press) {
    if (owner.current !== null || busy) return;
    const state = useStore.getState();
    setOpen(true);
    if (!mode || mode !== state.settings?.dictation?.live) return;
    if (target === 'session' && (!state.activeId || state.view !== 'chat')) {
      setNotice('Open a session or select Vox Bot first.');
      return;
    }
    if (target === 'vox' && (state.settings?.agent?.enabled === false || state.agent.unavailable || state.agent.busy)) {
      setNotice(state.agent.unavailable || (state.agent.busy ? 'Vox Bot is busy.' : 'Enable Vox Bot in Settings first.'));
      return;
    }
    reset();
    const epoch = generation.current;
    const context: VoiceContext = { target, sessionId: state.activeId, selection: selection || undefined };
    owner.current = source;
    const current = new VoiceTurn({
      phase: setPhase,
      preview: setWords,
      fail: error => { owner.current = null; setWords(''); setNotice(invokeErrorMessage(error)); },
      submit: text => void submit(context, text, epoch)
    }, startLiveClient);
    turn.current = current;
    void current.press(mode);
  }

  function release(source: Press) {
    if (source !== owner.current) return;
    owner.current = null;
    if (phase === 'starting') setNotice('Hold until the microphone is listening.');
    void turn.current?.release();
  }

  // Capture keyup even when the user releases Option first or focus moved within the app.
  useEffect(() => {
    function down(event: KeyboardEvent) {
      if (event.key === 'Escape' && open && !document.querySelector('.modal')) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (busy || speaking) reset(); else close();
        return;
      }
      if (!mode || !isTalkKey(event, shortcut) || document.querySelector('.modal, [aria-modal="true"]') ||
          document.activeElement?.matches('input[type="password"]')) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (!event.repeat) press('shortcut');
    }
    function up(event: KeyboardEvent) {
      if (owner.current !== 'shortcut') return;
      if (shortcut === 'f8' ? event.code !== 'F8' : !['Space', 'AltLeft', 'AltRight'].includes(event.code)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      release('shortcut');
    }
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
    };
  });

  useEffect(() => {
    const discard = () => { reset(); setSelection(''); };
    const off = useStore.subscribe((next, prev) => {
      if (next.activeId !== prev.activeId || next.view !== prev.view || next.settings?.dictation?.live !== prev.settings?.dictation?.live ||
          next.sessions.find(s => s.id === next.activeId)?.config.harness !== prev.sessions.find(s => s.id === prev.activeId)?.config.harness) discard();
    });
    window.addEventListener('blur', discard);
    return () => { off(); window.removeEventListener('blur', discard); discard(); };
  }, [shortcut]);

  useEffect(() => {
    if (phase !== 'listening') { setLevel(0); return; }
    const meter = setInterval(() => setLevel(turn.current?.level() ?? 0), 80);
    // Lost keyup must never leave a live microphone open indefinitely.
    const timeout = setTimeout(() => { reset(); setNotice('Recording discarded after two minutes.'); }, 120_000);
    return () => { clearInterval(meter); clearTimeout(timeout); };
  }, [phase]);

  const status = speaking ? 'Speaking' : waiting ? 'Waiting for reply…' : labels[phase];
  const hint = keyLabel(shortcut);
  return <>
    <button type="button" className={`titlebar-vesta voice-launcher${open ? ' open' : ''}`} aria-expanded={open}
      aria-label="Voice assistant" title={`Voice assistant · ${hint}`} onClick={() => open ? close() : setOpen(true)}>
      <Icon name="mic" size={14} /><span>Voice</span>
    </button>
    {open && createPortal(<section className="voice-assistant" aria-label="Voice assistant" data-testid="voice-assistant">
      <header><strong>Voice</strong><span className="voice-status" role="status">{status}</span>
        <button className="icon-btn" type="button" aria-label="Voice settings" onClick={() => { close(); openSettings('voice'); }}><Icon name="settings" size={15} /></button>
        <button className="icon-btn" type="button" aria-label="Close voice assistant" onClick={close}><Icon name="x" size={16} /></button>
      </header>
      {!mode ? <>
        <p>Choose a live transcription engine to talk without typing. Your composer mic still works for dictation.</p>
        <button type="button" className="btn btn-primary" onClick={() => { close(); openSettings('voice'); }}>Set up live voice</button>
      </> : <>
        <div className="voice-target" role="group" aria-label="Send voice to">
          {(['session', 'vox'] as const).map(value => <button key={value} type="button" disabled={busy} aria-pressed={target === value}
            onClick={() => { reset(); setSelection(''); setTarget(value); }}>{value === 'session' ? 'Current session' : 'Vox Bot'}</button>)}
        </div>
        <div className="voice-destination">{target === 'session' ? session?.title || 'No active session' : 'App assistant · Pi'} · {LIVE_LABELS[mode]}</div>
        {target === 'vox' && proposal && (
          <button type="button" className="btn" onClick={() => { close(); useStore.getState().openVesta(); }}>Review pending action in Vox Bot</button>
        )}
        <div className="voice-exchange" aria-live="polite">
          {words && <p className="voice-utterance">{words}</p>}
          {reply && <p>{reply}</p>}
          {notice && <p>{notice}</p>}
          {!words && !reply && !notice && <p className="muted">{busy ? 'Esc to discard' : 'Try “Show Git” or ask a question about this project.'}</p>}
        </div>
        {selection && <div className="voice-selection"><span>{selection}</span><button type="button" className="icon-btn" aria-label="Remove selection" onClick={() => setSelection('')} disabled={busy}><Icon name="x" size={14} /></button></div>}
        <button type="button" className="voice-hold" data-testid="voice-hold" aria-label="Hold to talk" aria-pressed={phase === 'listening'}
          onPointerDown={event => {
            if (event.button !== 0 || busy) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            press(event.pointerId);
          }}
          onPointerUp={event => release(event.pointerId)}
          onLostPointerCapture={event => { if (owner.current === event.pointerId) reset(); }}
          onPointerCancel={event => { if (owner.current === event.pointerId) reset(); }}
          onKeyDown={event => {
            if (event.code !== 'Space' && event.code !== 'Enter') return;
            event.preventDefault();
            if (!event.repeat) press('button');
          }}
          onKeyUp={event => { if (event.code === 'Space' || event.code === 'Enter') release('button'); }}
          onBlur={() => { if (owner.current === 'button') reset(); }}>
          {phase === 'listening' ? <span className="voice-level" aria-hidden>{[0.4, 0.7, 1, 0.7, 0.4].map((height, i) => <i key={i} style={{ height: 4 + 18 * height * level }} />)}</span> : <Icon name="mic" size={18} />}
          {busy ? phase === 'listening' ? 'Release to send' : labels[phase] : 'Hold to talk'}
          {shortcut !== 'off' && <kbd>{hint}</kbd>}
        </button>
        <div className="voice-tools">
          <button type="button" className="link-btn" disabled={busy} onMouseDown={event => event.preventDefault()} onClick={() => {
            const text = workspaceSelection();
            setSelection(text);
            setNotice(text ? 'Selection attached to your next request.' : 'Select transcript or file text first.');
          }}>Attach selection</button>
          {speaking && <button type="button" className="link-btn" onClick={() => player.stop()}>Stop speaking</button>}
          <label><input type="checkbox" checked={readAloud} onChange={event => {
            const next = event.target.checked;
            localStorage.setItem(speechKey, next ? 'yes' : 'no');
            setReadAloud(next);
            if (!next) player.stop();
          }} /> Speak replies</label>
        </div>
      </>}
    </section>, document.body)}
  </>;
}
