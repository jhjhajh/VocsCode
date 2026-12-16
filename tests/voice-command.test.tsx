/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '../src/renderer/src/store';
import type { SessionMeta } from '../src/shared/types';
import { confirmVoiceCommand } from '../src/renderer/src/components/composer/voice-command';

const { ask, send, settings } = vi.hoisted(() => ({ ask: vi.fn(), send: vi.fn(), settings: vi.fn() }));
vi.mock('../src/renderer/src/components/ui', async importOriginal => ({ ...await importOriginal<typeof import('../src/renderer/src/components/ui')>(), askConfirm: ask }));
vi.mock('../src/renderer/src/settings-nav', () => ({ openSettings: settings }));
vi.mock('../src/renderer/src/api', async importOriginal => ({ ...await importOriginal<typeof import('../src/renderer/src/api')>(), invoke: send }));
const session = { id: 'voice', title: 'Project', status: 'idle', config: { harness: 'claude' } } as SessionMeta;
const panel = vi.fn();
const run = (text: string) => confirmVoiceCommand(session, text, () => true);

beforeEach(() => {
  vi.clearAllMocks();
  ask.mockResolvedValue(true);
  useStore.setState({ sessions: [session], activeId: session.id, view: 'chat', drafts: { voice: 'keep draft' }, setPanelTab: panel });
});

describe('finalized voice commands', () => {
  it('routes exact navigation phrases only after confirmation', async () => {
    ask.mockResolvedValueOnce(false);
    await run('Open Settings.');
    expect(settings).not.toHaveBeenCalled();
    await run('Open Settings.');
    expect(settings).toHaveBeenCalledWith('voice');
    await run('Show the Git panel!');
    expect(panel).toHaveBeenCalledWith('branches');
    expect(send).not.toHaveBeenCalled();
  });
  it('submits just the confirmed utterance to the originating harness, not the draft', async () => {
    await run('Explain the failing test.');
    expect(send).toHaveBeenCalledExactlyOnceWith('sessions:send', { id: 'voice', input: { text: 'Explain the failing test.', mode: 'now' } });
    expect(useStore.getState().drafts.voice).toBe('keep draft');
  });
  it('does not convert speech into a shell or slash command or act on stale confirmation', async () => {
    await run('!echo test');
    await run('/merge');
    expect(ask).not.toHaveBeenCalled();
    ask.mockImplementationOnce(async () => { useStore.setState({ activeId: 'different' }); return true; });
    await run('check the build');
    expect(send).not.toHaveBeenCalled();
  });
});
