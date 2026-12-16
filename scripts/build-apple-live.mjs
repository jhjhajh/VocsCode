import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') process.exit(0);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'resources', 'apple-live');
const output = path.join(dir, 'vocs-apple-live');
const packaging = process.argv.includes('--package');
const sdk = spawnSync('xcrun', ['--sdk', 'macosx', '--show-sdk-version'], { encoding: 'utf8' });
if (!(Number.parseInt(sdk.stdout, 10) >= 26)) {
  await rm(output, { force: true });
  if (packaging) throw new Error('Apple Speech packaging requires the macOS 26 SDK or later.');
  process.stderr.write('Apple live dictation unavailable: install macOS 26+ development tools.\n');
  process.exit(0);
}
function run(tool, args) {
  const result = spawnSync('xcrun', [tool, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${tool} failed to build Apple live dictation.`);
}
await mkdir(dir, { recursive: true });
const source = path.join(root, 'native', 'apple-live', 'main.swift');
if (packaging) {
  // electron-builder can target both architectures on the same host. Never ship a host-only binary.
  const temp = await mkdtemp(path.join(tmpdir(), 'vocs-speech-'));
  try {
    const slices = ['arm64', 'x86_64'].map(arch => {
      const binary = path.join(temp, arch);
      run('swiftc', ['-target', `${arch}-apple-macosx26.0`, '-O', source, '-o', binary]);
      return binary;
    });
    run('lipo', ['-create', ...slices, '-output', output]);
  } finally { await rm(temp, { recursive: true, force: true }); }
} else {
  run('swiftc', ['-O', source, '-o', output]);
}
await chmod(output, 0o755);
