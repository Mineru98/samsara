## 작업 요약

QA cycle 1(3887eae)에서 재현된 사용자 문서 결함 D54·D55·D56 을 고쳤습니다. 목표는 0.3.x 사용자가 README 와 migration 가이드만 보고 0.4.0 을 설치하고 올리는 것입니다. 세 결함 모두 최신 main 에서 먼저 재현했고(before), 같은 절차로 고친 뒤를 확인했습니다(after).

- **D54 Grok 설치.** README 1단계 `grok plugin marketplace add Mineru98/samsara` 를 뺐습니다. 이제 `grok plugin install Mineru98/samsara --trust` 한 줄로 설치하고, 갱신은 `grok plugin update samsara` 입니다.
- **D55 merge-candidates.py.** 옛 명령과 같은 옵션의 대체 명령(`issue-merge.mjs candidates`·`schedule`)을 `docs/migration-0.4.0.md` 와 `skills/herdr-orch/SKILL.md` 에 적었습니다.
- **D56 플랫폼 표.** 표를 손으로 고치지 않고 `scripts/platform-table.mjs` 로 실측해 다시 쓰게 했습니다. 지금 표는 main `1097493`(#368·#369 merge 뒤)에 이 브랜치를 얹은 트리에서 잰 값입니다.

## 원인

- **D54.** Grok Build 1.0.97 의 마켓플레이스 스캐너는 저장소 루트를 가리키는 플러그인 경로를 받지 않습니다. `.claude-plugin/marketplace.json` 의 `"source": "./"` 는 `marketplace path is empty` 로, `.`·`./.`·`{type:local,path:"."}` 는 `must not contain current-directory components` 로 거부됩니다(`--debug-file` WARN). samsara 는 저장소 루트가 곧 플러그인이라 상대 경로로는 가리킬 수 없습니다. 반면 `grok plugin install Mineru98/samsara --trust` 는 마켓플레이스 없이 git 에서 바로 설치됩니다.
- **D55.** #215 가 스크립트를 지우면서 herdr-orch 본문만 `schedule` 로 바꿨습니다. 옛 이름으로 찾는 사용자를 위한 안내는 없었습니다.
- **D56.** 표는 a31c2c8 에서 손으로 잰 값(54개 파일)이었고, 다시 잴 도구가 없었습니다.

## 결정

Grok 용 마켓플레이스 매니페스트(`.grok-plugin/marketplace.json`)는 추가하지 않았습니다. URL source(`{"source":"url","url":"https://github.com/Mineru98/samsara.git"}`)면 `marketplace add` 가 통과하는 것을 확인했습니다. 하지만 그렇게 하면 플러그인 출처가 저장소 기본 브랜치에 묶여, `--git-ref` 로 고른 마켓플레이스 버전과 설치되는 플러그인 버전이 어긋날 수 있습니다. 버전을 맞춰야 할 파일도 하나 늘어납니다. 바로 설치하는 한 줄로 완료 기준을 채울 수 있어, 매니페스트를 추가할 이유가 없다고 판단했습니다.

플랫폼 표의 기준은 "main `1097493` 에 이 브랜치를 얹은 커밋"입니다. main 을 그대로 재면 이 PR 이 더하는 테스트 파일이 빠집니다. 그러면 merge 직후 표가 1개 적어지고 `--check` 가 바로 실패합니다. squash merge 뒤에는 측정한 커밋이 main 에서 사라집니다. 그래서 `--check` 는 커밋이 아니라 README.md·`.issue/` 를 뺀 코드 트리 해시를 비교합니다.

## 완료 기준 (QA cycle 1 추가분)

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| 빈 HOME 의 Grok 1.0.97 에서 README Grok 절 명령이 모두 exit 0, `plugin list` 에 samsara | 충족 | before 는 1단계 exit 1, RESULT fail. after 는 모든 명령 exit 0, RESULT pass(`grok-readme.txt`). 실제 `~/.grok` 은 처음부터 없었고 만들지 않았다 |
| 옛 `merge-candidates.py` 의 대체 명령 안내가 README 또는 migration 과 herdr-orch SKILL.md 에 있다 | 충족 | migration `바뀌는 것` 절, herdr-orch SKILL.md 5절. 문서의 `candidates` 명령을 실제로 실행해 exit 0 |
| README 플랫폼 표의 테스트 수·기준 SHA 가 대상 SHA 실측과 같다 | 충족(이 PR 기준) | `platform-table.mjs` 실측 61개 파일 1057건 중 1045 통과, 실패 0, skip 12. `--check` exit 0. squash 를 흉내 낸 커밋에서도 exit 0 |
| `doc-claims.mjs` 재실행 어긋남 0 | 충족 | 555개 대조, 어긋남 0 |
| 전체 회귀 실패 0, check-shared·capability-bundle 통과 | 충족 | 1057건 중 1045 통과, 실패 0, skip 12. TMPDIR 은 저장소 밖 |
| 수정 뒤 독립 QA(fe-qa) 재검증 | 이 세션 범위 밖 | 체크하지 않음 |

## 변경 전후

| 항목 | before (9b8ff6e) | after |
| --- | --- | --- |
| README Grok 절 명령 | `marketplace add` exit 1 → RESULT fail | `install --trust` exit 0, `plugin list` 에 samsara → RESULT pass |
| 옛 `merge-candidates.py` 실행 | `can't open file`, 세 문서에 언급 0건 | migration·herdr-orch SKILL.md 에 같은 옵션의 대체 명령 |
| 플랫폼 표 저장소 검사 행 | 54개 파일(a31c2c8 손 측정), HEAD 는 59개 | 61개 파일, 코드 트리 `fa1c97785f23`, `--check` 통과 |
| doc-claims | 543개 어긋남 0 | 555개 어긋남 0 |

## Grok 실측 (Grok Build 1.0.97, Linux aarch64, 빈 HOME)

- `grok plugin install Mineru98/samsara --trust` 는 GitHub 원본에서 설치되고 `plugin list`·`details` 에 samsara 가 나옵니다.
- `grok plugin update samsara` 는 로컬 git 사본을 v0.3.14 로 설치한 뒤 사본을 main 으로 옮기면 0.3.15 로 갱신합니다(`b5b4b4e → 02387b5`).
- `Mineru98/samsara@v0.3.14` 처럼 태그를 붙여 설치하면 `update` 가 `pinned to v0.3.14, skipping` 으로 건너뜁니다. README 에 이 동작을 적었습니다.
- 세션 안의 hook 실행은 로그인이 필요해 확인하지 못했고, 표에 미확인으로 남겼습니다.

## 변경 파일

- `README.md`. 설치 절 첫 문장, Grok 절(바로 설치·업데이트·태그 고정, `marketplace add` 를 쓰지 않는 이유), 플랫폼 표 머리말, Grok 행 실측, 저장소 검사 행 실측.
- `docs/migration-0.4.0.md`. Grok 업데이트 명령, `herdr-orch merge 후보 판정` 항목, 확인 결과의 Grok 문장.
- `skills/herdr-orch/SKILL.md`. 5절에 옛 `merge-candidates.py` 의 대체 명령 한 단락.
- `scripts/platform-table.mjs`(새 파일). 실측해 행을 다시 쓰는 기본 실행과 테스트를 돌리지 않는 `--check`.
- `scripts/platform-table.test.mjs`(새 파일). 측정·검사 8건. squash 뒤 측정 커밋이 사라진 경우, 취소된 테스트, 여러 플랫폼 행, 기본 브랜치 표기, 공통 조상이 없는 경우를 다룹니다.

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`. TMPDIR 은 저장소 밖 스크래치패드였고, 61개 파일 1057건 중 1045 통과, 실패 0, skip 12 입니다. skip 은 `wt` 가 없어서 10건, `pwsh` 가 없어서 2건입니다.
- `sh scripts/check-shared.sh` exit 0, `node scripts/build-phase-capability-bundle.mjs --check` exit 0, 남은 임시 폴더 0.
- `node scripts/platform-table.mjs --check` exit 0. 일부러 파일 수를 60 으로 바꾼 README 는 exit 1.
- #369·#368 merge 뒤 rebase 해서 다시 확인했습니다. 두 PR 은 README·migration·herdr-orch SKILL.md 를 건드리지 않았습니다. 바뀐 `--help` 의 `candidates`·`schedule` 사용법은 문서와 같습니다.
- 코드 리뷰(`issue-review`). 1차 high 1건(취소된 테스트를 확인으로 기록)과 3차 high 1건(squash 뒤 `--check` 실패)을 고쳤고, 매번 다시 리뷰를 받았습니다. 최종 리뷰는 critical 0, high 0, medium 0, low 2 이고 `review.json` 에 있습니다.

## 증거 원본

- before: [grok-readme.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/before/qa-cycle1/grok-readme.txt), [merge-candidates.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/before/qa-cycle1/merge-candidates.txt), [platform-table.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/before/qa-cycle1/platform-table.txt), [doc-claims.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/before/qa-cycle1/doc-claims.txt)
- 원인 실험: [grok-source-probe.sh](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/qa-cycle1/grok-source-probe.sh), [grok-source-probe.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/qa-cycle1/grok-source-probe.txt), 재실행용 [grok-readme.sh](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/qa-cycle1/grok-readme.sh)
- after: [grok-readme.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/qa-cycle1/grok-readme.txt), [grok-update.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/qa-cycle1/grok-update.txt), [grok-update-git.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/qa-cycle1/grok-update-git.txt), [merge-candidates.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/qa-cycle1/merge-candidates.txt), [platform-table.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/qa-cycle1/platform-table.txt), [platform-table-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/qa-cycle1/platform-table-check.txt), [platform-table-squash.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/qa-cycle1/platform-table-squash.txt), [doc-claims.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/qa-cycle1/doc-claims.txt), [regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/220/evidence/after/qa-cycle1/regression.txt)

캡처 이미지는 없습니다. 문서와 문서 측정 스크립트만 바뀐 이슈라 화면 비교가 의미가 없습니다. 대신 명령 실행 원문을 위 텍스트 증거로 남겼습니다.

## 남은 이슈

- **릴리즈 직전 재측정.** 표는 이 PR 을 얹은 트리 기준입니다. 이 PR 뒤에 다른 코드가 main 에 들어오면 `node scripts/platform-table.mjs --check` 가 exit 1 이 됩니다. 그때는 릴리즈 대상 커밋에서 `node scripts/platform-table.mjs` 를 다시 돌려 README 를 커밋합니다.
- **긴 TMPDIR 에서 실패하는 기존 테스트(이 이슈 범위 밖).** `issue-merge-resolver.test.mjs` 의 "링크된 워크트리면 git 공통 디렉터리를 codex 샌드박스 쓰기 범위에 넣는다" 는 TMPDIR 이 길면(177자에서 재현) 실패합니다. 원인은 `issue-merge-resolver.mjs:252` 입니다. 이 줄은 요약 출력에서 200자가 넘는 인자를 모두 `<지침>` 으로 가려서, 긴 `--add-dir` 경로까지 가립니다. 측정은 기본 `/tmp` 아래 임시 폴더로 했습니다.
- **Grok 세션 안의 hook 실행.** 로그인된 세션이 필요해 미확인입니다.
- **리뷰에서 넘긴 지적(medium·low).** `platform-table.mjs` 는 Windows 에서 TEMP/TMP 를 격리하지 않습니다. 이 밖에 하위 테스트 실패 시 `not ok` 줄 중복 출력, skip 사유의 `|` 미이스케이프, 테스트 파일 수를 index 로 셈, 로컬 `origin/HEAD` 가 낡으면 기본 브랜치 표기가 틀릴 수 있음이 남아 있습니다. 마지막 리뷰의 low 2건도 남깁니다. 코드 트리 해시가 README.md 전체를 빼서, README 를 읽는 테스트(`attribution.test.mjs`)에 영향을 주는 README 변경을 `--check` 가 잡지 못합니다. 또 `.issue/` 제외를 직접 검증하는 테스트가 없습니다.
