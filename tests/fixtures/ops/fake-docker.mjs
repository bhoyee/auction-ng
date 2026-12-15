// Stands in for `docker` and `systemctl` in tests/ops-collector.test.ts.
// FAKE_OPS points at a JSON file: { containers, systemd }.
import { readFileSync } from 'node:fs';
const fake = JSON.parse(readFileSync(process.env.FAKE_OPS, 'utf8'));
const args = process.argv.slice(2);
if (args[0] === 'ps') {
  if (fake.dockerDown) process.exit(1);
  for (const c of fake.containers) console.log(c.id + ' ' + c.service);
} else if (args[0] === 'logs') {
  const since = args.includes('--since')
    ? args[args.indexOf('--since') + 1]
    : '';
  const found = fake.containers.find((c) => c.id === args.at(-1));
  if (!found || found.broken) process.exit(1);
  // Docker's --since includes the given moment.
  // --tail takes the last lines first, then applies --since.
  const tail = args.includes('--tail')
    ? Number(args[args.indexOf('--tail') + 1])
    : found.lines.length;
  for (const [stream, at, line] of found.lines.slice(-tail))
    if (at >= since) process[stream].write(at + ' ' + line + '\n');
} else if (args[0] === 'show')
  console.log(
    Object.entries(fake.systemd?.[args[1]] ?? {})
      .map(([k, v]) => k + '=' + v)
      .join('\n'),
  );
