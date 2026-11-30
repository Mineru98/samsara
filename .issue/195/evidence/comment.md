## 작업 요약

세션을 시작할 때 플러그인 hook 이 git·node·gh·gh-attach·herdr·ocr·wt 의 설치 여부와 버전을 한 번에 점검하고, 결과를 `~/.issue/settings.json` 의 `cli` 키에 기록합니다.
모두 정상이면 아무것도 출력하지 않습니다. 문제가 있으면 OS 에 맞는 설치·업데이트 명령만 보여 주고, 설치는 실행하지 않습니다.
Claude Code·Codex·Grok Build 는 모두 플러그인 루트의 `hooks/hooks.json` 을 읽으므로 같은 스크립트를 연결했습니다.

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| 모든 CLI 정상 → 무출력 + 기록 | 충족 | 실제 환경 실행 stdout 0바이트, `cli` 7개 기록 (scenarios.txt 1절) |
| `wt` 없음 + provider native → 가이드 없이 미설치 기록 | 충족 | 같은 실행에서 `wt missing`, 테스트 `provider 가 native` |
| 필수 CLI 없음·구버전 → 가이드 출력 | 충족 | git 2.30.0·gh 미설치 가이드 예 (scenarios.txt 5절), 테스트 4건 |
| 기존 키(`worktree.layout` 등) 보존 | 충족 | 실행 전후 `worktree.layout = sibling`, 동시 세션 8개에서도 유지 |
| PATH 격리 테스트로 정상·미설치·구버전 | 충족 | `hooks/check-cli.test.mjs` 10건 통과 |
| Codex·Grok hook 지원 확인 | 충족 | 둘 다 지원. 같은 `hooks/hooks.json` 으로 연결하고 신뢰 절차를 README 에 적음 |

## 동작 비교

| 항목 | 전 | 후 |
| --- | --- | --- |
| `hooks/` | 없음 | `hooks.json`, `check-cli.sh`, `check-cli.mjs` |
| 세션 시작 점검 | 없음 | SessionStart(startup) 에서 1회, 실측 0.2초 |
| `~/.issue/settings.json` 의 `cli` | 없음 | 이름·경로·버전·점검 시각·상태·등급 |
| node 없는 환경 | 안내 없음 | sh 진입점이 Node.js 설치 안내 출력 |
| 응답 없는 CLI | - | 명령당 3초 제한, hook 은 항상 exit 0 |

원본: [before/state.txt](https://github.com/Mineru98/samsara/blob/main/.issue/195/evidence/before/state.txt) · [after/scenarios.txt](https://github.com/Mineru98/samsara/blob/main/.issue/195/evidence/after/scenarios.txt) · [after/test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/195/evidence/after/test.txt)

## 변경 파일

- `hooks/hooks.json` — SessionStart hook 등록. `sh "${CLAUDE_PLUGIN_ROOT}/hooks/check-cli.sh"`, 제한 30초
- `hooks/check-cli.sh` — node 18+ 확인 후 점검 실행, 없으면 OS 별 Node.js 안내. 항상 exit 0
- `hooks/check-cli.mjs` — 점검 대상 표, 버전 비교, 원자적 기록, 가이드 출력
- `hooks/check-cli.test.mjs` — HOME·PATH 격리 테스트 10건
- `skills/gh-setup/scripts/gh-env.mjs` — `detectOs`·`detectPackageManagers`·`planContext` export 만 추가. gh 설치 안내는 `buildPlan` 을 그대로 씀
- `README.md` — 세션 시작 CLI 점검 절

## 검증

- `node --test hooks/check-cli.test.mjs scripts/*.test.mjs` 29건 통과
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `claude plugin validate .` 통과
- 실제 Claude Code 세션(`claude -p --plugin-dir <worktree>`)에서 hook 이 실행되어 `cli` 기록이 생기고 `worktree.layout` 이 유지됨
- Codex·Grok 은 공식 문서로 지원을 확인했습니다(Codex `hooks/hooks.json` 기본 경로·`CLAUDE_PLUGIN_ROOT` 호환·`/hooks` 신뢰 필요, Grok `hooks/hooks.json`·`CLAUDE_PLUGIN_ROOT` 별칭·`--trust` 필요). 두 CLI 에서 직접 실행해 보지는 않았습니다
- 코드 리뷰(ocr delegation, 2회): critical 0 / high 0 / medium 2 / low 6. 1회차 medium(동시 세션에서 설정 키 유실 가능)은 임시 파일 + rename 기록으로 고쳤습니다

## 최소 버전 출처

- Node 18+: 모든 issue-* 스크립트 요구사항
- git 2.41+: `issue-review` 전제와 README
- gh·gh-attach·herdr·ocr·wt 는 문서화된 최소 버전이 없어 버전만 기록합니다

## 남은 이슈

완료 기준과 무관한 리뷰 지적은 [#254 세션 시작 CLI 점검 hook 견고성 보강](https://github.com/Mineru98/samsara/issues/254) 으로 옮겼습니다.

- medium: 설정 기록이 실패하면(쓰기 권한 없음 등) 가이드 대신 오류만 보입니다. 세션은 막히지 않습니다
- medium: Windows 에서 `git-wt` 로 설치된 Worktrunk 를 인식하지 못합니다
- low: 버전을 알 수 없으면 `ok` 로 기록, `GH_DATA_DIR` 미반영, SessionStart 출력이 모델 컨텍스트로만 감, 일부 경우 테스트 없음, 다른 설정 쓰기와의 잠금 없음
