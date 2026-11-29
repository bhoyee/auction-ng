// Publish an over-the-air update to installed apps (owner-approved
// 2026-11-29). Usage: pnpm mobile:update "What changed" [--channel preview]
//
// The update uses the Expo-hosted variables of the same environment as the
// APK builds (EXPO_PUBLIC_API_URL and friends). Local EXPO_PUBLIC_* values are
// removed first, so a localhost address can never reach installed phones, and
// app.config.ts checks the endpoints are public HTTPS before bundling.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const flag = args.indexOf('--channel');
const channel = flag >= 0 ? args[flag + 1] : 'preview';
const message = args.filter((_, i) => i !== flag && i !== flag + 1).join(' ');
if (!['preview', 'production'].includes(channel ?? ''))
  throw Error('Use --channel preview or --channel production.');
if (!message.trim())
  throw Error('Say what changed: pnpm mobile:update "Item page sections"');

const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !key.startsWith('EXPO_PUBLIC_'),
  ),
);
env.GIDDYDEAL_UPDATE_CHANNEL = channel;
// One quoted command line, so a message with spaces stays one argument on
// every platform (the message is limited to plain characters).
const text = message.trim().replace(/[^\w .,:;()/&+'-]/g, '');
const command = [
  'npx eas-cli update',
  `--channel ${channel}`,
  `--environment ${channel}`,
  `--message "${text}"`,
  '--non-interactive',
].join(' ');
const child = spawn(command, {
  cwd: path.join(root, 'apps/mobile'),
  env,
  stdio: 'inherit',
  shell: true,
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
