import type { LiveMode } from '../../shared/dictation';
import type { LiveEngine, LiveSink } from './live-engine';

type Open = (mode: LiveMode, sink: LiveSink, signal: AbortSignal) => Promise<LiveEngine>;
interface Recording {
  id: string;
  controller: AbortController;
  engine?: LiveEngine;
  timer?: NodeJS.Timeout;
  preview: string;
  bytes: number;
  finishing: boolean;
}

/** A single trusted desktop owns the mic. A fresh id isolates successive composer mounts. */
export class LiveRecording {
  private active?: Recording;
  private failure?: { id: string; error: Error };
  constructor(private readonly open: Open) {}

  private arm(record: Recording, ms: number): void {
    clearTimeout(record.timer);
    record.timer = setTimeout(() => this.close(record, new Error('Live dictation timed out.')), ms);
    record.timer.unref();
  }

  private close(record: Recording, error?: Error): void {
    if (this.active !== record) return;
    this.active = undefined;
    clearTimeout(record.timer);
    if (error) this.failure = { id: record.id, error };
    record.controller.abort();
    record.engine?.cancel();
  }

  async start(id: string, mode: LiveMode): Promise<void> {
    if (this.active) throw new Error('A live recording is already active.');
    this.failure = undefined;
    const record: Recording = { id, controller: new AbortController(), preview: '', bytes: 0, finishing: false };
    this.active = record;
    this.arm(record, 60_000);
    try {
      const engine = await this.open(mode, {
        preview: text => { if (this.active === record) record.preview = text; },
        fail: error => this.close(record, error)
      }, record.controller.signal);
      if (this.active !== record) {
        engine.cancel();
        throw this.inactive(id);
      }
      record.engine = engine;
      this.arm(record, 15_000);
    } catch (error) {
      this.close(record);
      throw error;
    }
  }

  private inactive(id: string): Error {
    return this.failure?.id === id ? this.failure.error : new Error('Live dictation is not active.');
  }

  private ready(id: string) {
    const record = this.active;
    if (!record || record.id !== id || !record.engine || record.finishing) throw this.inactive(id);
    return { record, engine: record.engine };
  }

  frame(id: string, pcm: Uint8Array): { preview: string } {
    const { record, engine } = this.ready(id);
    if (!(pcm instanceof Uint8Array) || !pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > 24_000) throw new Error('Invalid PCM frame.');
    try {
      record.bytes += pcm.byteLength;
      if (record.bytes > 48_000 * 600) throw new Error('Live dictation is limited to ten minutes.');
      this.arm(record, 15_000);
      engine.write(Buffer.from(pcm));
      if (this.active !== record) throw this.inactive(id);
      return { preview: record.preview };
    } catch (error) {
      this.close(record);
      throw error;
    }
  }

  async finish(id: string): Promise<{ text: string }> {
    const { record, engine } = this.ready(id);
    record.finishing = true;
    this.arm(record, 30_000);
    try {
      const text = await engine.finish();
      if (this.active !== record) throw this.inactive(id);
      return { text: text.trim() };
    } finally { this.close(record); }
  }

  cancel(id: string): void {
    if (this.active?.id === id) this.close(this.active);
  }

  dispose(): void {
    if (this.active) this.close(this.active);
    this.failure = undefined;
  }
}
