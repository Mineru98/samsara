# Evidence redactions

This directory contains locally redacted evidence. The redacted logs are not byte-for-byte originals.

- The recorded user's home-directory prefix was replaced with `<HOME>` in logs and descriptive text. In commands and the shell script, it was replaced with an appropriately quoted `$HOME` expansion so the remaining path can resolve relative to the reader's home directory.
- The recorded machine hostname was replaced with `<HOSTNAME>` in the before and after environment logs.
- Redacted files are `before/environment.txt`, `after/environment-local.txt`, `after/resolver-commands.txt`, `after/resolver-legacy-cleanhome-commands.txt`, `after/resolver-legacy-stdout.txt`, `after/roles-check.sh`, `after/roles-preflight.txt`, `after/roles-preflight-current.txt`, and `after/roles-preflight-workspace.txt`. Other existing files in the reviewed scope were not modified.
- Command paths still assume the same relative checkout layout and the recorded temporary directories and prerequisites. Redaction alone does not recreate that environment.
- Existing files whose names start with `roles-authenticated-` were excluded from review and modification. This note makes no claim about their contents.
- A local scan for common private-key, API-key, token, and credential-assignment patterns found no matches in the reviewed existing text files. Pattern scanning is not proof that every secret or identifier has been found.
