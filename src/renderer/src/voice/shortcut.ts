import { useSyncExternalStore } from 'react';
import { isMac, platform } from '../api';

export type TalkKey = 'alt-space' | 'f8' | 'off';
const storageKey = 'vocs.voiceShortcut';
const changed = 'vocs-voice-shortcut';
// Windows owns Alt+Space for the window menu. Do not intercept it.
export function talkKey(): TalkKey {
  const saved = localStorage.getItem(storageKey);
  if (saved === 'off' || saved === 'f8') return saved;
  return platform === 'win32' ? 'f8' : 'alt-space';
}
export function saveTalkKey(value: string): void {
  localStorage.setItem(storageKey, value);
  window.dispatchEvent(new Event(changed));
}
function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  return () => window.removeEventListener(changed, listener);
}
export function useTalkKey() { return useSyncExternalStore(subscribe, talkKey); }
export function keyLabel(key: TalkKey): string {
  return key === 'off' ? 'Button only' : key === 'f8' ? 'F8' : isMac ? '⌥ Option + Space' : 'Alt + Space';
}
export function isTalkKey(event: KeyboardEvent, key: TalkKey): boolean {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  if (key === 'f8') return !event.altKey && event.code === 'F8';
  return key === 'alt-space' && event.altKey && event.code === 'Space';
}
