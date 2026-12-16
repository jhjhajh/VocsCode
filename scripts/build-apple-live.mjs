import { mkdir, chmod } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.platform !== 'darwin') { console.log('Skipping Apple SpeechAnalyzer helper build (not macOS).'); process.exit(0); }
const dir = path.join(root, 'resources', 'apple-live');
const output = path.join(dir, 'vocs-apple-live');
await mkdir(dir, { recursive: true });
const result = spawnSync('swiftc', ['-O', '-framework', 'Speech', '-framework', 'AVFoundation', path.join(root, 'native', 'apple-live', 'main.swift'), '-o', output], { stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
await chmod(output, 0o755);
