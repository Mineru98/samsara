import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const gitKey = process.platform === 'win32' ? /^GIT_/i : /^GIT_/;
for (const key of Object.keys(process.env)) {
  if (gitKey.test(key)) delete process.env[key];
}

const checkout = realpathSync(fileURLToPath(new URL('..', import.meta.url))).split(sep).join('/');
if (checkout.endsWith('/*')) throw new Error(`safe.directory 에 정확한 경로로 지정할 수 없다: ${checkout}`);
process.env.GIT_CONFIG_COUNT = '3';
process.env.GIT_CONFIG_KEY_0 = 'safe.directory';
process.env.GIT_CONFIG_VALUE_0 = '';
process.env.GIT_CONFIG_KEY_1 = 'safe.directory';
process.env.GIT_CONFIG_VALUE_1 = checkout;
process.env.GIT_CONFIG_KEY_2 = 'commit.gpgsign';
process.env.GIT_CONFIG_VALUE_2 = 'false';
