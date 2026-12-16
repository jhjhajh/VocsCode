import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { LiveEngine, LiveSink } from './live-engine';

interface HelperMessage { type: 'preview' | 'final' | 'error'; text?: string; message?: string }
const MAX_QUEUED_BYTES = 2 * 1024 * 1024;

/** Starts Apple's on-device SpeechAnalyzer helper. Audio remains on stdin and is never persisted. */
export async function startApple(sink: LiveSink, language: string, signal: AbortSignal, helper: string, platform = process.platform): Promise<LiveEngine> {
  if (platform !== 'darwin') throw new Error('Apple live transcription is available only on macOS. Choose Local or Cloud under Settings → Voice.');
  if (signal.aborted) throw new Error('Apple live transcription was cancelled.');
  if (!existsSync(helper)) throw new Error('Apple live transcription helper is unavailable. Rebuild or reinstall Vocs Code, then check Settings → Voice.');

  const child = spawn(helper, ['--language', language], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let output = '';
  let failed: Error | undefined;
  let terminal = false;
  let finalText: string | undefined;
  let resolveFinish: ((text: string) => void) | undefined;
  let rejectFinish: ((error: Error) => void) | undefined;
  const fail = (error: Error) => {
    if (failed || (terminal && !resolveFinish)) return;
    failed = error;
    rejectFinish?.(error);
    sink.fail(error);
  };
  const onAbort = () => { fail(new Error('Apple live transcription was cancelled.')); child.kill(); };
  signal.addEventListener('abort', onAbort, { once: true });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    output += chunk;
    for (;;) {
      const newline = output.indexOf('\n');
      if (newline < 0) break;
      const line = output.slice(0, newline); output = output.slice(newline + 1);
      let message: HelperMessage;
      try { message = JSON.parse(line) as HelperMessage; }
      catch { fail(new Error('Apple live transcription helper returned invalid output.')); child.kill(); continue; }
      if (message.type === 'preview' && typeof message.text === 'string') {
        if (!failed && !terminal) sink.preview(message.text);
      } else if (message.type === 'final' && typeof message.text === 'string') {
        finalText = message.text;
      } else if (message.type === 'error') {
        fail(new Error(message.message || 'Apple SpeechAnalyzer failed.'));
      }
    }
  });
  child.stdin.on('error', (error) => fail(new Error(`Apple live transcription helper input failed: ${error.message}`)));
  child.once('error', (error) => fail(new Error(`Could not start Apple live transcription helper: ${error.message}`)));
  child.once('close', (code) => {
    signal.removeEventListener('abort', onAbort);
    if (output.trim()) fail(new Error('Apple live transcription helper returned an incomplete response.'));
    if (!failed && (code !== 0 || finalText === undefined || !resolveFinish)) fail(new Error('Apple live transcription helper stopped without a final transcript.'));
    if (resolveFinish && !failed && finalText !== undefined) resolveFinish(finalText);
    if (resolveFinish) rejectFinish = undefined;
  });

  const write = (pcm: Buffer) => {
    if (terminal || failed) return;
    if (pcm.length % 2) { fail(new Error('Apple live transcription requires complete PCM16 samples.')); child.kill(); return; }
    const line = `${JSON.stringify({ type: 'audio', pcm: pcm.toString('base64') })}\n`;
    if (child.stdin.writableLength + Buffer.byteLength(line) > MAX_QUEUED_BYTES) {
      fail(new Error('Apple live transcription helper is not consuming audio quickly enough.')); child.kill(); return;
    }
    try { child.stdin.write(line); } catch (error) { fail(new Error(`Apple live transcription helper input failed: ${String(error)}`)); child.kill(); }
  };
  return {
    write,
    finish: () => {
      if (terminal) return Promise.reject(new Error('Apple live transcription has already ended.'));
      terminal = true;
      return new Promise<string>((resolve, rejectPromise) => {
        resolveFinish = resolve;
        rejectFinish = rejectPromise;
        if (failed) { rejectPromise(failed); return; }
        try { child.stdin.end('{"type":"finish"}\n'); }
        catch (error) { fail(new Error(`Could not finish Apple live transcription: ${String(error)}`)); child.kill(); }
      });
    },
    cancel: () => {
      if (terminal) return;
      terminal = true;
      signal.removeEventListener('abort', onAbort);
      child.kill();
    }
  };
}
