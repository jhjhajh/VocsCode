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
  private readonly voicesChanged = () => this.playWhenVoiceAvailable();
  private deadline?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly onSpeaking: (value: boolean) => void,
    private readonly onError: (message: string) => void
  ) {
    this.synthesis = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  }

  private clearPending() {
    this.pending = undefined;
    clearTimeout(this.deadline);
    this.synthesis?.removeEventListener('voiceschanged', this.voicesChanged);
  }

  speak(text: string): void {
    this.stop();
    const cleanText = prepareSpeech(text);
    if (!cleanText) return;
    if (!this.synthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      this.onError('Speech playback is unavailable.');
      return;
    }
    const generation = this.generation;
    this.pending = { generation, text: cleanText };
    this.synthesis.addEventListener('voiceschanged', this.voicesChanged);
    this.deadline = setTimeout(() => this.fail(generation, 'No local speech voice is available. Check your system voice settings.'), 5000);
    this.playWhenVoiceAvailable();
  }

  stop(): void {
    this.generation += 1;
    this.clearPending();
    if (this.synthesis) this.synthesis.cancel();
    this.setSpeaking(false);
  }

  private playWhenVoiceAvailable(): void {
    const pending = this.pending;
    if (!pending || pending.generation !== this.generation || !this.synthesis) return;
    let voice: SpeechSynthesisVoice | undefined;
    try {
      const local = this.synthesis.getVoices().filter(candidate => candidate.localService);
      const language = navigator.language.toLowerCase();
      voice = local.find(item => item.lang?.toLowerCase() === language) ?? local.find(item => item.default) ?? local[0];
    } catch {
      this.fail(pending.generation, 'Unable to list local speech voices.');
      return;
    }
    if (!voice) return;
    this.clearPending();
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
    this.clearPending();
    this.setSpeaking(false);
    this.onError(message);
  }

  private setSpeaking(value: boolean): void {
    if (this.speaking === value) return;
    this.speaking = value;
    this.onSpeaking(value);
  }
}
