## 작업 요약

`start-tab.sh` 는 `/` 로 시작하고 700자를 넘는 첫 프롬프트를 받으면, 명령과 바로 뒤의 이슈 번호(`#530 #531`)는 슬래시 인자로 남기고 나머지 설명만 새 파일 `$PWD/.issue/herdr/prompts/prompt-XXXXXXXX`(mktemp, 디렉터리 700·파일 600)에 씁니다. 그리고 `/<명령> #N … <파일 절대경로> 의 지시를 Read 로 읽고 그대로 따른다` 만 보냅니다.
슬래시 프롬프트는 `pane send-text` 로 입력창에 넣은 뒤 `[Pasted` 표시가 보이는지 먼저 확인합니다. 표시가 보이면 제출하지 않고 `PASTED`(exit 3)로 멈춥니다.
처리 방식과 실측은 SKILL.md·tab-launch.md·merge-ops.md 에 적었습니다.

## 변경 전후

| | 전 | 후 |
| --- | --- | --- |
| 917~936자 `/mineru-mode …` 를 보내면 | `agent prompt` 로 917자를 그대로 보냄 → 입력창에서 접힘 ([기록](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/before/start-tab-long-slash.txt)) | 짧은 명령만 보냄. 실제 세션 첫 메시지가 `<command-name>/mstack:mineru-mode</command-name>` 로 기록되고 스킬이 로드됨 ([기록](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/after/real-herdr-long-slash.txt)) |
| 슬래시 명령이 붙여넣기로 접히면 | `working` 이라 성공으로 판단 | 제출 전에 감지해 `PASTED` exit 3. 실제 pane 에서 긴 입력은 감지(rc=0), 짧은 입력은 미감지(rc=1) |
| 새 테스트 3개 | 수정 전 스크립트에서 3개 모두 실패 ([기록](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/before/new-tests-on-old-script.txt)) | 통과 ([herdr-orch 145개](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/after/herdr-orch-tests.txt)) |

실측(herdr 0.9.5, Claude Code v2.1.341): 입력 전체가 764자일 때는 그대로였고, 804자부터 `[Pasted text #N]` 으로 접혔습니다. 한글도 글자 수로 셉니다. 짧은 여러 줄 입력은 줄 수만으로는 접히지 않았습니다. 접힌 채 제출하면 없는 명령도 일반 프롬프트로 처리되어 `working` 이 됩니다. 이 때문에 제출 뒤의 화면만으로는 실행 여부를 가릴 수 없습니다. 원본: [claude-code-paste-threshold.txt](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/before/claude-code-paste-threshold.txt)

## Dots 보정 (8069ea7)

| 지적 | 보정 |
| --- | --- |
| MAJOR 긴 merge 프롬프트에서 대상 이슈 번호가 슬래시 인자에서 사라짐 | 명령 바로 뒤의 `#N`·`N` 은 인자로 남기고 설명만 파일로 옮깁니다. 실제 herdr 에서 1034자 `/issue-merge #901 #902 …` 를 보내자 세션에 `<command-args>#901 #902 <파일> …` 로 기록되고, 워크트리 901·902·903 중 `TARGETS: #901 #902 / EXCLUDED: #903` 을 골랐습니다 ([기록](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/after/real-herdr-issue-merge-multi.txt)) |
| MAJOR agent 이름을 검증 없이 파일 경로에 씀 | 파일명은 이름과 무관하게 `mktemp` 로 새로 만듭니다. 같은 이름의 기존 파일·링크를 덮어쓰지 않습니다. prompts 디렉터리가 저장소 밖을 가리키면 파일도 tab 도 만들지 않고 exit 1 입니다. 다음 긴 프롬프트 기동 때 7일 지난 `prompt-*` 를 지웁니다. 정책은 tab-launch.md 에 적었습니다 |
| MINOR 전송·관찰 실패에도 Enter 진행 | `pane send-text` 실패, `wait-output` 의 timeout 이 아닌 오류(stderr `"code"` 로 구분, 실측)는 Enter 없이 `SEND_FAILED` exit 3 입니다 |

회귀 테스트 6개를 추가했고, 보정 전 스크립트에서 6개 모두 실패했습니다 ([기록](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/before/fix1-new-tests-on-old-script.txt)). 보정 뒤에는 통과합니다.

## 변경 파일

- `skills/herdr-orch/scripts/start-tab.sh`: 긴 슬래시 프롬프트를 대상 인자는 남기고 설명만 파일로 넘기며, 제출 전에 붙여넣기 접힘(`PASTED`)과 전송·관찰 실패(`SEND_FAILED`)를 가려 멈춥니다
- `skills/herdr-orch/scripts/start-tab.test.mjs`: 파일 경유, 대상 인자 보존, 파일 경계·덮어쓰기·정리, `PASTED`, `SEND_FAILED` 테스트를 추가했습니다
- `skills/herdr-orch/scripts/herdr-lookup.test.mjs`: stub 의 `pane wait-output` 이 실제 herdr 처럼 미일치 시 stderr 에 timeout 오류를 쓰고 실패하도록 고쳤습니다
- `skills/herdr-orch/SKILL.md`, `references/tab-launch.md`, `references/merge-ops.md`: `PASTED`·`SEND_FAILED` 처리, 파일 정책, 실측을 추가했습니다

## 검증

- herdr-orch 테스트 151개가 모두 통과했습니다. 저장소 전체(`issue-plan-register` 제외) 2393개 중 실패 1개는 이 브랜치와 무관한 `external-calls.test.mjs` 이고 단독 재실행에서 통과했습니다 ([기록](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/after/herdr-orch-tests.txt))
- 실제 herdr tab 에서 936자 `/mstack:mineru-mode …`(보정 전 커밋)와 1034자 `/issue-merge #901 #902 …`(8069ea7)를 보냈습니다. 둘 다 `working` exit 0 이었고 세션 기록에 `<command-name>` 이 남았습니다
- 코드 리뷰([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/530/evidence/review.json), 8069ea7): critical 0 / high 0 / medium 1 / low 4

## 남은 이슈

- (medium) Enter 재전송 판정은 보낸 첫 줄 전체를 화면에서 찾습니다. 긴 프롬프트의 짧은 명령은 절대경로 때문에 입력창에서 두 줄로 접혀, 첫 Enter 가 빠지면 재전송하지 못하고 `NOT_STARTED` 로 끝날 수 있습니다
- (low) `[Pasted text` 를 글자로 담은 짧은 슬래시 프롬프트는 접히지 않아도 `PASTED` 로 판정됩니다
- (low) 명령 종류와 무관하게 명령 바로 뒤의 맨 숫자도 인자로 남고(`/issue-start 3 단계로 …`), `#530, #531` 처럼 구두점이 붙은 번호는 파일로 갑니다
- (low) `find -mtime +7` 은 실제로 8일 이상 된 파일을 지웁니다
- (low) 긴 프롬프트의 Enter 재전송 경로, 맨 숫자·여러 줄 본문 형식은 테스트가 없습니다
- codex(cx)의 붙여넣기 접힘 기준은 실측하지 않았습니다. 감지 정규식에는 `[Pasted Content` 도 들어 있습니다
