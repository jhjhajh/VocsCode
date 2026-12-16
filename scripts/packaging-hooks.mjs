import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterPack as graphifyAfterPack, beforePack as graphifyBeforePack } from './graphify-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export async function beforePack(context) {
  if (context.electronPlatformName === 'darwin') {
    const build = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-apple-live.mjs'), '--package'], { stdio: 'inherit' });
    if (build.error) throw build.error;
    if (build.status !== 0) throw new Error(`Apple live helper build failed (${build.status ?? 'signal'}).`);
  }
  await graphifyBeforePack(context);
}
export async function afterPack(context) { await graphifyAfterPack(context); }
