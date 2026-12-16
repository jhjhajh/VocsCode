import { z } from 'zod';
import { LIVE_MODES } from '../../shared/dictation';
import type { DictationService } from '../dictation/service';
import { startWhisper } from '../dictation/live-whisper';
import { LiveRecording } from '../dictation/live-recording';
import { resolveProviderApiKey } from '../models/providers';
import type { HandlerContext } from './context';

const idSchema = z.string().uuid();

export function registerLiveDictation({ deps, handle, onShutdown }: HandlerContext, dictation: () => DictationService): () => void {
  const { settings, secrets } = deps;
  const live = new LiveRecording(async (mode, sink, signal) => {
    const config = settings.get();
    const voice = config.dictation;
    if (!voice || voice.live !== mode) throw new Error('Select this live engine in Settings → Voice first.');
    if (mode === 'whisper') {
      const local = dictation().local;
      return startWhisper(sink, (wav, abort) => local.transcribe(wav, abort), signal);
    }
    if (mode === 'apple') {
      const { startApple } = await import('../dictation/apple');
      signal.throwIfAborted();
      return startApple(sink, voice.language, signal, deps.runtime.resource('apple-live', 'vocs-apple-live'));
    }
    // Live mode never changes the user's saved clip provider or reuses a compatible server's key.
    const provider = config.providers.find(p => p.id === 'openai');
    if (!provider || provider.kind !== 'openai' || provider.enabled === false || provider.baseUrl?.replace(/\/+$/, '') !== 'https://api.openai.com/v1') {
      throw new Error('Enable the official OpenAI provider in Settings → Providers & keys for live transcription.');
    }
    const key = await resolveProviderApiKey(provider, id => secrets.get(id));
    if (!key) throw new Error('Add an OpenAI API key in Settings → Providers & keys to use live transcription.');
    const { startRealtime } = await import('../dictation/realtime');
    signal.throwIfAborted();
    return startRealtime(sink, key, voice.language, signal);
  });
  handle('dictation:liveStart', ({ id, mode }) => live.start(idSchema.parse(id), z.enum(LIVE_MODES).parse(mode)));
  handle('dictation:liveFrame', ({ id, pcm }) => live.frame(idSchema.parse(id), pcm));
  handle('dictation:liveFinish', ({ id }) => live.finish(idSchema.parse(id)));
  handle('dictation:liveCancel', ({ id }) => live.cancel(idSchema.parse(id)));
  const dispose = () => live.dispose();
  onShutdown(dispose);
  return dispose;
}
