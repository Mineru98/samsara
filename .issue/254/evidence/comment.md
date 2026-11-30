## 작업 요약

세션 시작 CLI 점검 hook 이 설정 파일에 쓰지 못해도 설치 안내를 끝까지 보여 주고, 설치 상태를 실제와 맞게 기록하도록 고쳤습니다.
바꾸기 전에는 `~/.issue` 가 읽기 전용이면 node 오류로 hook 이 죽어 안내가 하나도 나오지 않았습니다. 이제는 안내를 그대로 내고 경고 한 줄을 덧붙인 뒤 exit 0 으로 끝납니다.
Claude Code·Codex 에서는 안내가 `systemMessage` 로 사용자 화면에 보입니다. 지금까지는 평문 stdout 이라 모델 컨텍스트로만 들어갔습니다.

## 요구사항별 결정

| 요구사항 | 결정 | 근거 |
| --- | --- | --- |
| 설정 기록 실패 | 반영 | 쓰기 예외를 잡아 `.tmp` 가 있으면 지우고, 안내 끝에 `! … 에 쓸 수 없어 점검 결과를 기록하지 않았습니다.` 한 줄을 붙입니다. `.tmp` 정리마저 실패하면(Windows 잠금 등) 같은 한 줄이 `… 임시 파일 <경로> 도 지우지 못했습니다.` 로 바뀝니다. 어느 경우든 안내는 그대로 나가고 exit 0 입니다. 모든 CLI 가 정상이면 경고 한 줄만 냅니다. Grok 요약 줄에는 `settings.json 에 쓸 수 없어 기록 못 함` 이 붙습니다 |
| Windows `git-wt` | 반영 | 플랫폼이 windows 면 `wt` 대신 `git-wt` 를 찾아 `wt` 로 기록합니다. Windows 의 `wt` 는 Windows Terminal 이라 그대로 찾으면 Worktrunk 로 잘못 인식합니다 |
| 버전 미상 | 반영 | 실행 파일은 있는데 `--version` 을 읽지 못하면 `unknown` 으로 기록합니다. 설치는 되어 있으므로 설치 안내는 내지 않습니다. 저장소 안에 `cli` 키를 읽는 코드는 없어 다른 동작에 영향이 없습니다 |
| gh 데이터 폴더 | 일부 반영 | gh 는 `GH_DATA_DIR` 를 읽지 않습니다. gh 2.102.0 바이너리에 이 문자열이 없습니다. gh 가 실제로 쓰는 순서([go-gh `DataDir`](https://github.com/cli/go-gh/blob/trunk/pkg/config/config.go): `XDG_DATA_HOME` → Windows `LocalAppData` → `~/.local/share/gh`)에 맞췄습니다. 바뀐 점은 Windows 에서도 `XDG_DATA_HOME` 을 먼저 본다는 것입니다 |
| 사용자 화면 표시 | 반영 | hook 으로 실행될 때(`CLAUDE_PLUGIN_ROOT` 가 있고 Grok 이 아닐 때)는 `{"systemMessage", "hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext"}}` JSON 으로 냅니다. 두 런타임 모두 SessionStart 평문 stdout 은 모델 컨텍스트로만 넘기고 `systemMessage` 는 사용자에게 보여 줍니다([Claude Code hooks](https://code.claude.com/docs/en/hooks), [Codex hooks](https://developers.openai.com/codex/hooks)). node 가 없을 때 sh 진입점도 같은 형식입니다. 터미널에서 직접 실행하면 지금처럼 평문입니다 |
| 테스트 보강 | 반영 | herdr·ocr 미설치, gh-attach 만 미설치, provider `auto`, 설정 쓰기 실패 테스트를 추가했습니다. 쓰기 실패는 다섯 경우입니다. 읽기 전용 폴더, 폴더 자리에 파일이 있어 폴더를 만들 수 없음, rename 잠금 뒤 `.tmp` 정리, `.tmp` 정리까지 잠김, Grok 입니다 |
| 설정 쓰기 경합 | 반영하지 않음 ([#204](https://github.com/Mineru98/samsara/issues/204) 범위) | 잠금을 걸려면 gh-env·issue-common 의 설정 쓰기와 오래 남은 잠금 처리를 함께 바꿔야 합니다. hook 은 이미 쓰기 직전에 다시 읽고 임시 파일을 rename 하므로 반쯤 쓰인 파일을 만들지 않습니다. 깨진 파일을 읽으면 기록을 건너뜁니다. 남는 위험은 몇 ms 사이에 다른 스크립트가 바꾼 키를 덮어쓰는 경우 하나라서, 이 이슈의 범위에서는 비용이 더 큽니다 |

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| 설정 폴더가 읽기 전용이어도 가이드 출력 + exit 0 | 충족 | 시나리오 1(전/후), 테스트 `설정 폴더가 읽기 전용이어도 …` |
| 요구사항마다 반영 또는 미반영 이유 | 충족 | 위 표 |
| 추가한 경우마다 PATH 격리 테스트 | 충족 | 새 테스트 15건. 모두 HOME·PATH 를 임시 폴더로 바꿔 sh 진입점으로 실행합니다 |

## 동작 비교

같은 스크립트(`capture.sh`)로 HOME·PATH 를 격리해 바꾸기 전후를 돌렸습니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| 1. 설정 폴더 읽기 전용 + gh 미설치 | stdout 없음. stderr 에 `EACCES` 스택. 안내가 사라짐 | gh 설치 안내 + 경고 한 줄, exit 0, `.tmp` 없음 |
| 2. windows + worktrunk + `git-wt` 만 설치 | `wt` missing, 설치 안내 출력 | `wt` ok 0.9.0, 출력 없음 |
| 3. herdr `--version` 실패 | `herdr ok null` | `herdr unknown null` |
| 4. `XDG_DATA_HOME` 재지정 | gh-attach ok | gh-attach ok (Linux 는 원래 맞았음, Windows 순서만 바뀜) |
| 5. hook 실행 + gh 미설치 | 평문 stdout (모델에게만 전달) | `systemMessage` JSON |
| 6. hook 실행 + node 없음 | 평문 stdout | `systemMessage` JSON |

원본: [before/scenarios.txt](https://github.com/Mineru98/samsara/blob/main/.issue/254/evidence/before/scenarios.txt) · [after/scenarios.txt](https://github.com/Mineru98/samsara/blob/main/.issue/254/evidence/after/scenarios.txt) · [capture.sh](https://github.com/Mineru98/samsara/blob/main/.issue/254/evidence/capture.sh) · [after/test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/254/evidence/after/test.txt)

## 변경 파일

- `hooks/check-cli.mjs` — 기록 결과를 `written`·`corrupt`·`unwritable`·`stranded`(`.tmp` 도 못 지움)로 나누고 쓰기·정리 실패를 잡음, `unknown` 상태, Windows `git-wt`, gh 데이터 폴더 순서, hook 실행 시 JSON 출력
- `hooks/check-cli.sh` — node 없음 안내도 hook 실행 시 `systemMessage` JSON. 외부 명령 없이 sh 만으로 만듭니다
- `hooks/check-cli.test.mjs` — 새 테스트 15건, 버전 미상 테스트에 `unknown` 확인 추가. Windows 잠금은 Linux 에서 만들 수 없어서 `.tmp` 대상 `renameSync`·`rmSync` 가 EBUSY 를 던지는 preload 를 `NODE_OPTIONS=--import` 로 주입합니다
- `README.md` — `git-wt`, 쓰기 실패 경고, `systemMessage` 표시, `unknown` 상태 설명

## 검증

- `node --test hooks/check-cli.test.mjs scripts/*.test.mjs` 47건 통과 (hook 28건, skipped 0)
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `claude plugin validate .` 통과
- root 대응. root 는 `chmod` 로 막은 쓰기를 무시합니다. 그래서 말 그대로 읽기 전용 폴더를 확인하는 테스트 하나만 root 에서 사유를 달고 skipped 로 보고합니다. 통과로 세지 않습니다. 같은 실패 경로는 권한과 무관한 ENOTDIR·잠금 주입 테스트가 root 에서도 확인합니다. 이 컴퓨터에서는 root 로 직접 돌릴 수 없었습니다(sudo 는 비밀번호 필요, user namespace 막힘). 대신 테스트 프로세스의 `getuid` 를 0 으로 바꿔 돌렸고, 27건 통과·1건 skipped(사유 포함)를 확인했습니다([after/test-as-root-uid.txt](https://github.com/Mineru98/samsara/blob/main/.issue/254/evidence/after/test-as-root-uid.txt))
- 폴더를 만들지 못하는 경우의 테스트가 결함 하나를 잡아 고쳤습니다. `.tmp` 가 생기지도 않았는데 `rmSync` 가 ENOTDIR 를 던져서 "임시 파일도 지우지 못했다"는 틀린 경고가 나갔습니다. 지금은 `.tmp` 가 있을 때만 지웁니다
- after 캡처에서 PATH 에 `awk` 가 없으면 node 없음 안내가 빈 메시지로 나가는 문제를 찾았습니다. sh 만으로 줄을 잇도록 고치고, 테스트 PATH 에서도 `awk` 를 빼서 다시 생기면 테스트가 잡습니다
- Windows 와 실제 Claude Code·Codex·Grok 세션에서는 띄워 보지 않았습니다. Windows 경로는 `settings.platform.os` 를 windows 로 둔 Linux 테스트로, 화면 표시는 두 런타임의 공식 문서로 확인했습니다
- 코드 리뷰(ocr delegation, 3회. 최종 f1b26cb 기준): critical 0 / high 0 / medium 0 / low 5

## 남은 이슈

- low: Grok 에서는 CLI 가 모두 정상이어도 설정 쓰기에 실패하면 exit 1 입니다. Grok 이 hook 출력을 보여 주는 유일한 경로라서 의도한 동작이고, Grok 은 실패한 hook 을 무시하고 세션을 잇습니다. Grok 요약 줄은 `.tmp` 가 남았는지까지는 알리지 않습니다
- low: Grok 의 `stranded` 테스트는 stderr 요약만 확인하고 stdout 안내와 경고 줄은 확인하지 않습니다. 이 둘은 Grok 이 아닌 경로의 테스트가 확인합니다
- low: Windows `git-wt` 판정이 실제 OS 대신 `settings.platform.os` 를 먼저 봅니다. 설치 안내의 OS 판정과 같은 기준입니다
- low: 중첩 삼항식 두 곳이 남아 있습니다. sh 의 JSON 은 줄바꿈만 이스케이프합니다. 현재 문구에는 따옴표·역슬래시가 없습니다
