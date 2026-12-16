import { expect, it, vi } from 'vitest';
import { deferred } from '../src/main/util/async';
import { VoiceTurn } from '../src/renderer/src/voice/turn';
import type { LiveClient } from '../src/renderer/src/live-client';

function fixture() {
  const opened = deferred<LiveClient>();
  const transcript = deferred<string>();
  const engine = { cancel: vi.fn(), finish: vi.fn(() => transcript.promise), level: () => 0.4 };
  const submit = vi.fn();
  const phase = vi.fn();
  const preview = vi.fn();
  const fail = vi.fn();
  const start = vi.fn(() => opened.promise);
  const turn = new VoiceTurn({ phase, preview, fail, submit }, start);
  return { opened, transcript, engine, turn, submit, phase, start, fail };
}

it('never sends when released before mic startup and discards late capture', async () => {
  const f = fixture();
  const pending = f.turn.press('apple');
  await f.turn.release();
  f.opened.resolve(f.engine);
  await pending;
  expect(f.engine.cancel).toHaveBeenCalledOnce();
  expect(f.submit).not.toHaveBeenCalled();
  expect(f.phase).toHaveBeenLastCalledWith('idle');
});
it('commits once on release, not on key repeat, and suppresses a canceled final', async () => {
  for (const canceled of [false, true]) {
    const f = fixture();
    f.opened.resolve(f.engine);
    await f.turn.press('apple');
    await f.turn.press('apple');
    expect(f.start).toHaveBeenCalledOnce();
    expect(f.turn.level()).toBe(0.4);
    const pending = f.turn.release();
    await f.turn.release();
    expect(f.engine.finish).toHaveBeenCalledOnce();
    expect(f.submit).not.toHaveBeenCalled();
    if (canceled) f.turn.cancel();
    f.transcript.resolve('  follow up  ');
    await pending;
    if (canceled) expect(f.submit).not.toHaveBeenCalled();
    else expect(f.submit).toHaveBeenCalledExactlyOnceWith('follow up');
  }
});
