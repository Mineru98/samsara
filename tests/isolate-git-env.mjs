import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const gitKey = process.platform === 'win32' ? /^GIT_/i : /^GIT_/;
for (const key of Object.keys(process.env)) {
  if (gitKey.test(key)) delete process.env[key];
}

const configDir = mkdtempSync(join(tmpdir(), 'samsara-test-git-'));
process.once('exit', () => rmSync(configDir, { recursive: true, force: true }));
Object.assign(process.env, { GIT_CONFIG_GLOBAL: join(configDir, 'config'), GIT_CONFIG_NOSYSTEM: '1' });
