### 플랫폼별 설치·실행 확인 결과

실제로 설치하고 실행한 결과만 적습니다. 실행하지 않은 것은 미확인으로 남깁니다. Claude Code·Codex 설치 실험은 0.4.0(`main` `a31c2c8`) 사본으로 했습니다. 저장소 검사 행은 `node scripts/platform-table.mjs` 가 행에 적힌 기준 커밋에서 잰 값으로 다시 씁니다. `--check` 는 README.md·`.issue/` 를 뺀 코드 트리와 테스트 파일 수가 그 측정과 같은지 확인합니다.

| 플랫폼 | 결과 | 확인한 내용 |
| --- | --- | --- |
| Linux aarch64 · Claude Code 2.1.333 | 확인 | 격리 `HOME` 에서 로컬 마켓플레이스 등록, `claude plugin install`, 0.3.15 → 0.4.0 `claude plugin update`, `uninstall`·`marketplace remove` 뒤 v0.3.15 사본으로 재설치. 설치본의 `hooks.json` 명령을 `CLAUDE_PLUGIN_ROOT` 로 직접 실행했고 스킬 스크립트를 실행. 아래 Codex 와 함께 확인 항목 58개 통과 |
| Linux aarch64 · Codex CLI 0.172.0 | 확인 | 같은 격리 환경에서 로컬 마켓플레이스 등록, `codex plugin add` 로 0.3.15 설치와 0.4.0 갱신, `codex plugin remove`·`marketplace remove` 뒤 v0.3.15 사본으로 재설치 |
| Linux aarch64 · 저장소 검사 | 확인 | 기준 커밋 `1c7d00f`, 코드 트리 `f44b0985dd72`. 전체 `*.test.mjs` 65개 파일 1224건 중 1214 통과, 실패 0, skip 10. `node scripts/verify-distribution.mjs` 는 pass 11, fail 0, not-run 2(T40). skip 사유는 Worktrunk(wt) 없음 10건 |
| Linux aarch64 · PowerShell 경로 | 확인 | Ubuntu 24.04.5, Node.js v24.22.1, PowerShell 7.7.0, 기준 커밋 `1c7d00f`. `SAMSARA_TEST_PWSH`로 PowerShell을 지정해 `gh-env.test.mjs`의 `gh-env.ps1 폴백은` 테스트 3건을 실행했으며 통과 3, 실패 0, skip 0. 이 중 두 건은 실제 PowerShell 프로세스를 실행해 설정 폴더 쓰기 실패 처리와 플랫폼·파일 권한을 확인함 |
| 실제 세션 안의 hook 실행 · Codex hook 신뢰(`/hooks`) | 미확인 | 로그인된 대화형 세션이 필요해 자동 실험에 넣지 못함. hook 명령은 위처럼 직접 실행함 |
| GitHub 원본 마켓플레이스(`Mineru98/samsara`) | 미확인 | 0.4.0 이 아직 릴리즈 전이라 로컬 사본으로 대신함 |
| Linux aarch64 · Grok Build 1.0.97 | 확인 | 빈 `HOME` 에서 위 설치 명령으로 GitHub 원본 설치, `plugin list`·`details`. 로컬 git 사본으로 0.3.14 설치 뒤 `grok plugin update samsara` 로 0.3.15 갱신. `marketplace add` 가 저장소 루트 플러그인을 받지 않는 것도 확인 |
| Grok Build 세션 안의 hook 실행 | 미확인 | 로그인된 세션이 필요함 |
| macOS · Windows | 미확인 | 실행 환경이 없음. lock 의 자식 프로세스 확인은 Linux 에서만 하고, 그 밖에서는 소유자가 끝난 lock 을 `unknown` 으로 보류하도록 설계됨 |

환경은 Ubuntu 24.04.5 LTS(`/etc/os-release`), Node.js v24.22.1, Git 2.43.0 입니다. 실험 스크립트와 로그는 이슈 #220 의 증거(`.issue/220/evidence/after/`)에 있고, 테스트 상태는 [16. T01~T70 보고서](docs/architecture/0.4.0/16-test-status-report.md) 의 T40 행에 있습니다.
