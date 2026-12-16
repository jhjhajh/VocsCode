const MAX_SPOKEN_CHARACTERS = 800;

function prepareSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\bwww\.\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SPOKEN_CHARACTERS)
    .trim();
}

/** Speaks bounded replies using only locally installed browser speech voices. */
export class VoicePlayback {
  private generation = 0;
  private pending?: { generation: number; text: string };
  private speaking = false;
  private readonly synthesis?: SpeechSynthesis;
  private readonly voicesChanged: () => void;

  constructor(
    private readonly onSpeaking: (value: boolean) => void,
    private readonly onError: (message: string) => void
  ) {
    this.synthesis = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
    this.voicesChanged = () => this.playWhenVoiceAvailable();
    this.synthesis?.addEventListener('voiceschanged', this.voicesChanged);
  }

  speak(text: string): void {
    this.stop();
    const cleanText = prepareSpeech(text);
    if (!cleanText) return;
    if (!this.synthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      this.onError('Speech playback is unavailable.');
      return;
    }
    this.pending = { generation: this.generation, text: cleanText };
    this.playWhenVoiceAvailable();
  }

  stop(): void {
    this.generation += 1;
    this.pending = undefined;
    if (this.synthesis) this.synthesis.cancel();
    this.setSpeaking(false);
  }

  private playWhenVoiceAvailable(): void {
    const pending = this.pending;
    if (!pending || pending.generation !== this.generation || !this.synthesis) return;
    let voice: SpeechSynthesisVoice | undefined;
    try {
      voice = this.synthesis.getVoices().find(candidate => candidate.localService);
    } catch {
      this.fail(pending.generation, 'Unable to list local speech voices.');
      return;
    }
    if (!voice) return;
    this.pending = undefined;
    try {
      const utterance = new SpeechSynthesisUtterance(pending.text);
      utterance.voice = voice;
      utterance.onstart = () => {
        if (pending.generation !== this.generation) return;
        this.setSpeaking(true);
      };
      utterance.onend = () => {
        if (pending.generation !== this.generation) return;
        this.setSpeaking(false);
      };
      utterance.onerror = event => {
        this.fail(pending.generation, `Speech playback failed: ${event.error || 'unknown error'}.`);
      };
      this.synthesis.speak(utterance);
    } catch (error) {
      this.fail(pending.generation, `Speech playback failed: ${error instanceof Error ? error.message : String(error)}.`);
    }
  }

  private fail(generation: number, message: string): void {
    if (generation !== this.generation) return;
    this.pending = undefined;
    this.setSpeaking(false);
    this.onError(message);
  }

  private setSpeaking(value: boolean): void {
    if (this.speaking === value) return;
    this.speaking = value;
    this.onSpeaking(value);
  }
}
