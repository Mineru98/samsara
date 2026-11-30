관련 이슈: [#195 필수 CLI 설치·버전 점검 hook 추가](https://github.com/Mineru98/samsara/issues/195) (통합 테스트 뒤 close)

## Why

samsara 가 의존하는 CLI 가 없거나 오래됐을 때 작업 도중이 아니라 세션 시작 시점에 알 수 있게 합니다. 점검 결과는 `~/.issue/settings.json` 에 남겨 다른 스킬이 다시 확인할 근거로 씁니다.

## 변경 내용

- `hooks/hooks.json` — SessionStart(startup) hook 등록. Claude Code·Codex·Grok Build 가 모두 플러그인 루트의 이 파일을 읽습니다
- `hooks/check-cli.sh` — sh 진입점. node 18+ 이면 점검을 실행하고, 아니면 OS 별 Node.js 안내를 냅니다. exit 0 으로 끝나되, Grok 에서 안내가 필요하면 요약 한 줄을 stderr 로 내고 exit 1(Grok 은 fail-open)
- `hooks/check-cli.mjs` — git(2.41+)·node(18+)·gh / gh-attach·herdr·ocr / wt 점검, `cli` 키 원자적 기록, 문제가 있을 때만 설치·업데이트 명령 출력. Grok 은 SessionStart stdout 을 버리므로 stderr 한 줄 요약도 냅니다. gh 는 `gh-setup` 의 `buildPlan` 을 그대로 씁니다
- `hooks/check-cli.test.mjs` — HOME·PATH 격리 테스트 13건(Grok 3건 포함)
- `skills/gh-setup/scripts/gh-env.mjs` — `detectOs`·`detectPackageManagers`·`planContext` export 추가
- `README.md` — 세션 시작 CLI 점검 절, Codex `/hooks` 신뢰와 Grok `--trust` 안내, Grok 표시 제약과 결과 확인 방법

## 검증

- `node --test hooks/check-cli.test.mjs scripts/*.test.mjs` 32건 통과
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `claude plugin validate .` 통과
- 실제 Claude Code 세션(`claude -p --plugin-dir`)에서 hook 실행과 `cli` 기록, `worktree.layout` 유지 확인
- 동시 세션 8개 실행 뒤에도 기존 키 유지, 임시 파일 잔여 없음
- Codex·Grok 은 공식 문서로 지원을 확인했고 직접 실행은 하지 않았습니다
- 코드 리뷰 2회: critical 0 / high 0 / medium 2 / low 6. 남은 지적은 [#254](https://github.com/Mineru98/samsara/issues/254) 로 옮겼습니다

## 증거

[전후 리포트 보기](https://github.com/Mineru98/samsara/issues/195#issuecomment-7284271192)
