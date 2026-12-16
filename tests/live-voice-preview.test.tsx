/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DictationControl } from '../src/renderer/src/components/DictationControl';
import { useStore } from '../src/renderer/src/store';
import { DEFAULT_DICTATION } from '../src/shared/dictation';
import type { AppSettings } from '../src/shared/types';

const capture = vi.hoisted(() => vi.fn());
vi.mock('../src/renderer/src/live-capture', () => ({ startLiveCapture: capture }));
let frame: (audio: Uint8Array) => void;
let revision: string;
const invoke = vi.fn(async (channel: string): Promise<unknown> => {
  if (channel === 'dictation:liveFrame') return { preview: revision };
  if (channel === 'dictation:liveFinish') return { text: 'hello world' };
  return undefined;
});
const stop = vi.fn();
const cancel = vi.fn();
const onText = vi.fn();
const onCommand = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(window, { harness: { platform: 'darwin', invoke } });
  useStore.setState({ activeId: 'one', view: 'chat', settings: { providers: [], dictation: { ...DEFAULT_DICTATION, live: 'apple' } } as unknown as AppSettings });
  capture.mockImplementation(async (_device, deliver) => { frame = deliver; return { stop, cancel, level: () => 0 }; });
});
afterEach(cleanup);

async function mount() {
  const view = render(<DictationControl onText={onText} onCommand={onCommand} />);
  const mic = view.getByTestId('dictation-mic');
  fireEvent.click(mic);
  await waitFor(() => expect(mic.getAttribute('aria-pressed')).toBe('true'));
  return { ...view, mic };
}

it('revises live words before stop and inserts only the final text, once', async () => {
  const { mic, getByTestId } = await mount();
  for (const text of ['first draft', 'corrected words']) {
    revision = text;
    await act(async () => frame(new Uint8Array(48)));
    expect(getByTestId('live-voice-preview').textContent).toContain(text);
  }
  expect(getByTestId('live-voice-preview').textContent).not.toContain('first draft');
  expect(onText).not.toHaveBeenCalled();
  fireEvent.click(mic);
  await waitFor(() => expect(onText).toHaveBeenCalledExactlyOnceWith('hello world'));
  expect(stop).toHaveBeenCalledOnce();
  expect(onCommand).not.toHaveBeenCalled();
  expect(invoke.mock.calls.map(call => call[0])).not.toContain('dictation:transcribe');
});

it.each(['Escape', 'switch', 'unmount'])('discards audio on %s, including queued replies', async reason => {
  const { unmount } = await mount();
  const response = Promise.withResolvers<unknown>();
  invoke.mockImplementationOnce(() => response.promise);
  await act(async () => frame(new Uint8Array(48)));
  if (reason === 'Escape') fireEvent.keyDown(window, { key: 'Escape' });
  if (reason === 'switch') act(() => useStore.setState({ activeId: 'two' }));
  if (reason === 'unmount') unmount();
  await act(async () => response.resolve({ preview: 'late' }));
  expect(cancel).toHaveBeenCalledOnce();
  expect(invoke.mock.calls.map(call => call[0])).toContain('dictation:liveCancel');
  expect(onText).not.toHaveBeenCalled();
  expect(onCommand).not.toHaveBeenCalled();
});
