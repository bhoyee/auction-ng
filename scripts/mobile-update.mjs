// Publish an over-the-air update to installed apps (owner-approved
// 2026-11-29). Usage: pnpm mobile:update "What changed" [--channel preview]
//
// The update must use the same public endpoints as the APK builds. EAS reads
// the app config before it loads its environment variables, so this script
// reads the public EXPO_PUBLIC_* values of that EAS environment itself,
// checks they are public HTTPS origins (the same rule as builds) and passes
// them in explicitly. Local EXPO_PUBLIC_* values are never used, so a
// localhost address can never reach installed phones.
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const mobile = path.join(root, 'apps/mobile');
const require = createRequire(import.meta.url);
const { validateBuildEndpoints } = require(
  path.join(mobile, 'lib/build-endpoints.cjs'),
);

const args = process.argv.slice(2);
const flag = args.indexOf('--channel');
const channel = flag >= 0 ? args[flag + 1] : 'preview';
// Everything except "--channel <name>" (when given) is the message.
const message = args
  .filter((_, i) => flag < 0 || (i !== flag && i !== flag + 1))
  .join(' ');
if (!['preview', 'production'].includes(channel ?? ''))
  throw Error('Use --channel preview or --channel production.');
if (!message.trim())
  throw Error('Say what changed: pnpm mobile:update "Item page sections"');

// The public values of that EAS environment (never secrets: only EXPO_PUBLIC_*).
const listed = execFileSync(
  'npx',
  ['eas-cli', 'env:list', '--environment', channel, '--format', 'short'],
  {
    cwd: mobile,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'ignore'],
  },
);
const publicValues = Object.fromEntries(
  listed
    .split(/\r?\n/)
    .map((line) => /^(EXPO_PUBLIC_[A-Z0-9_]+)=(.*)$/.exec(line.trim()))
    .filter((match) => match !== null)
    .map((match) => [match[1], match[2]]),
);
// Same rule as builds: every endpoint set, public HTTPS, no local address.
validateBuildEndpoints(channel, publicValues);

const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('EXPO_PUBLIC_'),
    ),
  ),
  ...publicValues,
  GIDDYDEAL_UPDATE_CHANNEL: channel,
};
// One quoted command line, so a message with spaces stays one argument on
// every platform (the message is limited to plain characters).
const text = message.trim().replace(/[^\w .,:;()/&+'-]/g, '');
const command = [
  'npx eas-cli update',
  `--channel ${channel}`,
  `--environment ${channel}`,
  // The app has no web build; Android is the only native build so far.
  '--platform android',
  `--message "${text}"`,
  '--non-interactive',
].join(' ');
const child = spawn(command, {
  cwd: mobile,
  env,
  stdio: 'inherit',
  shell: true,
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
