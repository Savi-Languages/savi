#!/usr/bin/env node
// Put the QA app in the background long enough to cross its native deadlines.
import { spawnSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
const device = process.argv[2];
if (!device) throw Error('Usage: node apps/mobile/scripts/check-background.mjs DEVICE_ID');
const root = fileURLToPath(new URL('../../../', import.meta.url));
for (const name of ['boundary', 'sleep']) {
  for (const stage of ['start', 'finish']) {
    if (stage === 'finish') await setTimeout(12000);
    const result = spawnSync('maestro', ['--device', device, 'test',
      `apps/mobile/qa/flows/${name}-${stage}.yaml`, '--test-output-dir',
      `.test-runtime/native-qa/background-${device}-${name}-${stage}`],
      {cwd: root, env: {...process.env, ...(device.startsWith('emulator-') ? {ANDROID_SERIAL: device} : {})}, stdio: 'inherit'});
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
