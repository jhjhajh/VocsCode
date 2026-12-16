import type { LiveMode } from '../../../shared/dictation';
import type { LiveClient, startLiveClient } from '../live-client';

export type VoiceTarget = 'session' | 'vox';
/** Snapshot at press time. A release must never silently move between sessions or destinations. */
export interface VoiceContext {
  target: VoiceTarget;
  sessionId: string | null;
  selection?: string;
}
export type VoicePhase = 'idle' | 'starting' | 'listening' | 'finishing';
interface Callbacks {
  phase(value: VoicePhase): void;
  preview(text: string): void;
  fail(error: unknown): void;
  submit(text: string): void;
}

/** One physical press owns the stream through finalization, even if the key is released during startup. */
export class VoiceTurn {
  private token?: AbortController;
  private client?: LiveClient;
  private finishing = false;
  constructor(private readonly out: Callbacks, private readonly start: typeof startLiveClient) {}

  level(): number { return this.client?.level() ?? 0; }

  async press(mode: LiveMode): Promise<void> {
    if (this.token) return;
    const token = new AbortController();
    this.token = token;
    this.out.phase('starting');
    const fail = (error: unknown) => {
      if (token !== this.token) return;
      this.cancel();
      this.out.fail(error);
    };
    try {
      const client = await this.start(mode, token.signal, text => {
        if (this.token === token) this.out.preview(text);
      }, fail);
      if (this.token !== token) { client.cancel(); return; }
      this.client = client;
      this.out.phase('listening');
    } catch (error) { fail(error); }
  }

  async release(): Promise<void> {
    if (this.finishing || !this.token) return;
    if (!this.client) { this.cancel(); return; }
    const token = this.token;
    this.finishing = true;
    this.out.phase('finishing');
    try {
      const text = (await this.client.finish()).trim();
      if (token !== this.token) return;
      this.cancel();
      if (text) this.out.submit(text);
      else this.out.fail(new Error('No speech heard. Hold the button until you finish speaking.'));
    } catch (error) {
      if (token !== this.token) return;
      this.cancel();
      this.out.fail(error);
    }
  }

  cancel(): void {
    const token = this.token;
    if (!token) return;
    this.token = undefined;
    this.client = undefined;
    this.finishing = false;
    token.abort();
    this.out.phase('idle');
  }
}
