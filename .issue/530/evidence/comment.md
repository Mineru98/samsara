## 작업 요약

`start-tab.sh` 는 `/` 로 시작하고 700자를 넘는 첫 프롬프트를 받으면, 명령 뒤의 본문을 `$PWD/.issue/herdr/prompts/<agent>.md` 에 씁니다. 그리고 `/<명령> <파일 절대경로> 의 지시를 Read 로 읽고 그대로 따른다` 만 보냅니다.
슬래시 프롬프트는 `pane send-text` 로 입력창에 넣은 뒤 `[Pasted` 표시가 보이는지 먼저 확인합니다. 표시가 보이면 제출하지 않고 `PASTED`(exit 3)로 멈춥니다.
처리 방식과 실측은 SKILL.md·tab-launch.md·merge-ops.md 에 적었습니다.

## 변경 전후

| | 전 | 후 |
| --- | --- | --- |
| 917~936자 `/mineru-mode …` 를 보내면 | `agent prompt` 로 917자를 그대로 보냄 → 입력창에서 접힘 ([기록](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/before/start-tab-long-slash.txt)) | 짧은 명령만 보냄. 실제 세션 첫 메시지가 `<command-name>/mstack:mineru-mode</command-name>` 로 기록되고 스킬이 로드됨 ([기록](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/after/real-herdr-long-slash.txt)) |
| 슬래시 명령이 붙여넣기로 접히면 | `working` 이라 성공으로 판단 | 제출 전에 감지해 `PASTED` exit 3. 실제 pane 에서 긴 입력은 감지(rc=0), 짧은 입력은 미감지(rc=1) |
| 새 테스트 3개 | 수정 전 스크립트에서 3개 모두 실패 ([기록](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/before/new-tests-on-old-script.txt)) | 통과 ([herdr-orch 145개](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/after/herdr-orch-tests.txt)) |

실측(herdr 0.9.5, Claude Code v2.1.341): 입력 전체가 764자일 때는 그대로였고, 804자부터 `[Pasted text #N]` 으로 접혔습니다. 한글도 글자 수로 셉니다. 짧은 여러 줄 입력은 줄 수만으로는 접히지 않았습니다. 접힌 채 제출하면 없는 명령도 일반 프롬프트로 처리되어 `working` 이 됩니다. 이 때문에 제출 뒤의 화면만으로는 실행 여부를 가릴 수 없습니다. 원본: [claude-code-paste-threshold.txt](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/before/claude-code-paste-threshold.txt)

## 변경 파일

- `skills/herdr-orch/scripts/start-tab.sh`: 긴 슬래시 프롬프트를 파일로 넘기고, 제출 전에 붙여넣기 접힘을 감지해 `PASTED` 로 멈춥니다
- `skills/herdr-orch/scripts/start-tab.test.mjs`: 긴 슬래시 프롬프트의 파일 경유, 짧은 슬래시 프롬프트, `PASTED` 테스트를 추가했습니다
- `skills/herdr-orch/scripts/herdr-lookup.test.mjs`: stub 의 `pane wait-output` 이 실제 herdr 처럼 일치하는 출력이 없으면 실패하도록 고쳤습니다
- `skills/herdr-orch/SKILL.md`, `references/tab-launch.md`, `references/merge-ops.md`: `PASTED` 처리와 실측을 추가했습니다

## 검증

- `node --test scripts/*.test.mjs skills/herdr-orch/scripts/*.test.mjs`: 319개 모두 통과했습니다
- 실제 herdr tab 에서 수정한 스크립트로 936자 `/mstack:mineru-mode …` 를 보냈습니다. 결과는 `working` exit 0 이었고, 세션 기록에 `<command-name>` 이 남았습니다
- 코드 리뷰([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/review.json)): critical 0 / high 0 / medium 1 / low 5

## 남은 이슈

- (medium) 긴 프롬프트는 첫 공백에서 잘라 명령 이름만 남기고 나머지를 모두 파일로 옮깁니다. 그래서 `/issue-merge #1 #2 <긴 요약>` 같은 경우에는 이슈 번호도 파일 안에 들어가고, 명령은 파일을 읽은 뒤에야 대상을 압니다
- (low) 공백 없이 700자를 넘는 슬래시 프롬프트, 그리고 `/` 나 `..` 가 든 agent 이름은 처리하지 않습니다. 지금 호출자는 이런 값을 넘기지 않습니다
- (low) `pane send-text`·`wait-output` 의 herdr 오류는 구분하지 않고 `NOT_STARTED` 로 끝납니다. 줄바꿈된 긴 경로 때문에 Enter 재전송 판정이 빗나갈 수 있습니다
- (low) 테스트는 700/701자 경계와 슬래시 경로의 Enter 재전송을 다루지 않습니다
- codex(cx)의 붙여넣기 접힘 기준은 실측하지 않았습니다. 감지 정규식에는 `[Pasted Content` 도 들어 있습니다
