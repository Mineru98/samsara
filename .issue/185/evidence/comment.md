## 작업 요약

`issue-merge` 가 되돌리기 쉬운 두 곳에서 더는 묻지 않습니다. 7단계 정리에서는 PR 이 merge 됐고 이슈가 닫혔으며 미커밋 변경이 없고 지금 작업 중이 아닌 워크트리, 그 로컬 브랜치, `.issue/merge/base` 를 바로 지운 뒤 목록으로 보고합니다. 5단계에서는 해소 diff 가 critic PASS(`proceed`, blocking·warnings 0건)이고 한쪽 경로 결정이 없으며 fast-forward push 면 승인 없이 push 하고 diff 요약을 보고합니다.
조건 밖은 예전처럼 묻습니다. critic 지적, 경로 남김/지움 결정, force 가 필요한 push, 미커밋·열린 이슈·작업 중 워크트리가 여기에 해당합니다. 원격 작업 브랜치 삭제는 계속 따로 묻습니다. `~/.issue/settings.json` 에 `"merge": { "autoProceed": false }` 를 두면 전부 예전 동작으로 돌아갑니다.

화면이 없는 CLI·문서 변경이라 캡처 대신 실제 명령 출력을 텍스트 증거로 남겼습니다.

## 변경 전후

| 항목 | 전 | 후 |
| --- | --- | --- |
| 해소 push (SKILL.md 규칙) | 항상 diff 를 보여주고 승인 | critic PASS · 경로 결정 없음 · fast-forward 면 자동 push 후 보고. 그 밖은 승인 |
| 자기 승인 금지 원칙 | "비판 서브에이전트도 함께 본다" | push 전 critic PASS 가 승인을 대신한다고 SKILL.md·merge-plan.md 5절·6절에 명시 |
| 7단계 정리 | 항상 목록을 보여주고 확인 | `cleanup --dry-run` 이 `auto: true` 인 대상은 바로 정리 후 보고. `auto: false` 는 `askReasons` 와 함께 질문 |
| 판정 근거 | 없음 (사람이 판단) | 이슈 닫힘, PR `MERGED`, `git status --porcelain` 비어 있음, 현재 cwd 아님, `autoProceed` |
| 끄는 방법 | 없음 | `merge.autoProceed: false`. `cleanup --dry-run` 과 `resolve --continue` 출력에 `autoProceed` 로 드러남 |

실측 (`after/02-cleanup-dry-run.txt`, 가짜 gh 로 이슈 CLOSED · PR MERGED):

```text
깨끗한 워크트리            auto: true,  askReasons: []            워크트리는 그대로 남음 (dry-run)
wip.txt 추가               auto: false, askReasons: [미커밋 변경 있음]
autoProceed: false 설정    auto: false, askReasons: [merge.autoProceed 가 false]
```

원본: `.issue/185/evidence/before/01-approval-rules.txt`, `.issue/185/evidence/after/`

## 변경 파일

- `skills/issue-merge/scripts/issue-merge.mjs`: `cleanup --dry-run` 판정(`auto`, `askReasons`), `merge.autoProceed` 읽기, `resolve --continue` 출력에 `autoProceed`, 허용 옵션에 `--dry-run`.
- `skills/issue-merge/scripts/issue-merge-cleanup.test.mjs` (신규): 가짜 gh 와 임시 HOME 으로 자동/질문 판정 6가지 조건.
- `skills/issue-merge/SKILL.md`: 해소 push hard-rule.
- `skills/issue-merge/references/merge-plan.md`: 5절 "결과를 보여주고 승인받는다" 조건표, 6절 critic PASS 문구.
- `skills/issue-merge/references/verify-and-close.md`: 6절 정리 절차.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: 번들 해시 재생성.

## 검증

- `node --test issue-merge-cleanup.test.mjs issue-merge-args.test.mjs`: 6/6 통과 (`after/03-tests.txt`). 변경 전 코드는 `cleanup --dry-run` 을 모르는 옵션으로 거부한다.
- 저장소 전체 `node --test`: 156개 중 153 통과. 실패 3건은 `tools/issue-ontology` 의 `ajv` 미설치 때문이며 main 체크아웃에서도 같은 3건이 실패합니다.
- `node scripts/build-phase-capability-bundle.mjs --check`: closure 42/42, 3 copies match. `sh scripts/check-shared.sh`: 4 copies match.
- 코드 리뷰(issue-review, 구현 세션과 분리된 서브에이전트) 2회. 1회차 low 지적 중 심볼릭 링크 경로의 현재 워크트리 판정과 `resolve --continue` 안내 문구를 고쳤습니다. 최종 회차는 critical 0 / high 0 / medium 1 / low 4 입니다.

## 남은 이슈

- (medium) `git status --porcelain` 은 gitignore 된 파일을 보지 않는데 `git worktree remove` 는 그 파일도 지웁니다. `--ignored` 를 넣지 않은 이유는 issue-start 가 모든 워크트리에 gitignore 된 `.issue/<번호>/` 를 복사하므로 자동 정리가 사실상 꺼지기 때문입니다. 예전 흐름도 "전부 정리" 한 번이면 같은 명령으로 같은 파일을 지웠습니다.
- (low) PR 조회 실패와 PR 없음이 모두 "PR 이 merge 되지 않음" 으로 보고됩니다. 자동 정리는 어느 경우든 막힙니다.
- (low) 판정 한 번에 설정 파일을 두 번 읽습니다. 레거시 `~/.issue-plugin` 이 남아 있으면 dry-run 중에도 설정을 한 번 옮겨 씁니다(기존 `readIssueSettings` 동작).
- (low) push 가 거부된 `resolve --continue` 출력에는 `autoProceed` 필드가 없습니다. 이 경우는 어차피 질문 대상입니다.
- (low) gh 조회 실패, 이슈 번호 없는 브랜치, `status:close` 라벨로 닫힌 이슈에 대한 테스트가 없습니다.
- 자동 오케스트레이터용 phase API(`issue-merge-phase.mjs`)의 `closed-issue-worktree-cleanup`·`conflict-resolution-push` 는 여전히 `approval-required` 입니다. 이번 완료 기준 밖이라 후속 이슈 [#191](https://github.com/Mineru98/samsara/issues/191) 로 남깁니다.
