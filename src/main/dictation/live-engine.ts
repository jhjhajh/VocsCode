/** One desktop recording. Audio is mono PCM16LE, 24 kHz. Never store audio or log transcripts. */
export interface LiveSink {
  /** Full replacement preview, including any already-stable words. */
  preview(text: string): void;
  fail(error: Error): void;
}

export interface LiveEngine {
  write(pcm: Buffer): void;
  finish(): Promise<string>;
  cancel(): void;
}
