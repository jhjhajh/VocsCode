import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('node:fs', () => ({ existsSync: () => true }));
import { startApple as openApple } from '../src/main/dictation/apple';
import type { LiveSink } from '../src/main/dictation/live-engine';
const startApple = (sink: LiveSink, language: string, signal: AbortSignal) => openApple(sink, language, signal, '/fixture/helper', 'darwin');

class FakeStream extends EventEmitter {
  writableLength = 0;
  setEncoding() { return this; }
  writes: string[] = [];
  write(value: string) { this.writes.push(value); return true; }
  end(value?: string) { if (value) this.writes.push(value); }
}
class FakeChild extends EventEmitter {
  stdin = new FakeStream();
  stdout = new FakeStream();
  stderr = new EventEmitter();
  kill = vi.fn(() => true);
  output(value: object) { this.stdout.emit('data', `${JSON.stringify(value)}\n`); }
  close(code = 0) { this.emit('close', code, null); }
}
let child: FakeChild;
beforeEach(() => {
  vi.clearAllMocks(); child = new FakeChild(); mocks.spawn.mockReturnValue(child);
});

describe('Apple live adapter', () => {
  it('streams PCM, exposes revisions and returns only a final result after helper closes', async () => {
    const preview = vi.fn(); const fail = vi.fn(); const controller = new AbortController();
    const engine = await startApple({ preview, fail }, 'en-US', controller.signal);
    engine.write(Buffer.from([1, 0]));
    expect(JSON.parse(child.stdin.writes[0]).pcm).toBe(Buffer.from([1, 0]).toString('base64'));
    child.output({ type: 'preview', text: 'hello' });
    expect(preview).toHaveBeenCalledWith('hello');
    const result = engine.finish();
    expect(child.stdin.writes.at(-1)).toBe('{"type":"finish"}\n');
    child.output({ type: 'final', text: 'hello world' });
    child.close();
    await expect(result).resolves.toBe('hello world');
    expect(fail).not.toHaveBeenCalled();
  });

  it('fails if the helper closes without a final transcript', async () => {
    const fail = vi.fn();
    const engine = await startApple({ preview: vi.fn(), fail }, 'en-US', new AbortController().signal);
    const result = engine.finish(); child.close();
    await expect(result).rejects.toThrow(/without a final transcript/);
    expect(fail).toHaveBeenCalledTimes(1);
  });

  it('aborting during finish rejects the pending operation and kills the helper once', async () => {
    const fail = vi.fn(); const controller = new AbortController();
    const engine = await startApple({ preview: vi.fn(), fail }, 'en-US', controller.signal);
    const result = engine.finish(); controller.abort(); child.close(1);
    await expect(result).rejects.toThrow(/cancelled/);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(fail).toHaveBeenCalledTimes(1);
  });

  it('rejects finish when helper stdin errors instead of swallowing EPIPE', async () => {
    const fail = vi.fn(); const engine = await startApple({ preview: vi.fn(), fail }, 'en-US', new AbortController().signal);
    const result = engine.finish(); child.stdin.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' })); child.close(1);
    await expect(result).rejects.toThrow(/broken pipe/);
    expect(fail).toHaveBeenCalledTimes(1);
  });

  it('cancels cleanly without reporting a failure', async () => {
    const fail = vi.fn();
    const engine = await startApple({ preview: vi.fn(), fail }, 'en-US', new AbortController().signal);
    engine.cancel(); child.close(1);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(fail).not.toHaveBeenCalled();
  });
});
