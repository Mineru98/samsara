const gitKey = process.platform === 'win32' ? /^GIT_/i : /^GIT_/;
for (const key of Object.keys(process.env)) {
  if (gitKey.test(key)) delete process.env[key];
}
