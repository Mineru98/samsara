## 작업 요약

이제 `issue-merge` 의 충돌 해소 서브에이전트(`yamato-merge-resolver`)를 어느 CLI 로 돌릴지 호스트가 아니라 새 서브커맨드 `resolver runner` 가 정합니다. 정하는 순서는 `~/.issue/settings.json` 의 `merge.resolverRunner` → 설치 상태입니다. 둘 다 설치돼 있고 설정이 없을 때만 묻고(권장 codex), 하나만 설치돼 있으면 묻지 않고 진행합니다.
사다리는 버전 없는 모델 계열로 정의하고, 실행할 때 최신 버전으로 해석합니다. codex 는 `codex debug models` 에서 계열별 최고 버전을 고르고, claude 는 `opus`·`fable` 별칭을 그대로 넘깁니다. `resolver run` 은 실행 계열이 호스트와 달라도 돌 수 있도록 resolver 를 `codex exec` 또는 `claude -p` 로 실행합니다.

화면이 없는 CLI·문서 변경이라 캡처 대신 실제 명령 출력을 텍스트 증거로 남겼습니다.

## 변경 전후

| 항목 | 전 | 후 |
| --- | --- | --- |
| 실행 계열 | 호스트(Claude Code / Codex)가 곧 실행 계열 | 설정 → 설치 상태 → 질문. 기본 권장 codex. `resolver runner [--set]` |
| codex 사다리 | `gpt-6.1-sol` low → medium → high → `gpt-6-astra` low → medium (5단계, 버전 고정) | sol medium → sol high → astra low → astra medium (4단계). 지금 해석값 `gpt-6.2-sol`, `gpt-6.2-astra` |
| claude 사다리 | `opus` high 고정, 재시도 2회 | opus high → fable low → fable medium → fable high (4단계) |
| 최신 버전 추종 | 문서를 손으로 고쳐야 함 | 실행 시점 해석. 가짜 카탈로그에 `gpt-6.3-sol` 을 넣으면 자동으로 그것을 고름 (테스트) |
| resolver 실행 | `spawn_agent` 인자로 model·effort 전달 (Codex 호스트만) | `resolver run --step <n>` 이 CLI 로 실행. 실행 전후 HEAD·MERGE_HEAD 를 비교해 커밋·merge 상태 유실을 실패로 잡음 |

실측 (이 머신, codex-cli 0.172.0 / Claude Code 2.1.332):

```text
둘 다 설치·설정 없음   runner: null, needsChoice: true, recommended: codex
claude 만 있는 PATH    runner: claude, source: only-installed
codex 만 있는 PATH     runner: codex,  source: only-installed
codex 사다리           gpt-6.2-sol medium / gpt-6.2-sol high / gpt-6.2-astra low / gpt-6.2-astra medium
claude 사다리          opus high / fable low / fable medium / fable high
```

원본: `.issue/183/evidence/before/`, `.issue/183/evidence/after/`

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-resolver.mjs` (신규): 실행 계열 판정·설정 저장, 계열별 최신 모델 해석, CLI 실행과 HEAD/merge 상태 가드.
- `skills/issue-merge/scripts/issue-merge.mjs`: `resolver` 서브커맨드 연결, 허용 옵션.
- `skills/issue-merge/scripts/issue-merge-resolver.test.mjs` (신규): 가짜 `codex`/`claude` 와 임시 HOME 으로 19개 케이스.
- `skills/issue-merge/SKILL.md`: subagents 표기, 재시도·실행 계열 hard-rule, "resolver 실행 계열과 사다리" 절.
- `skills/issue-merge/references/merge-plan.md`: 5절 resolver 실행 절차, 실행 계열 질문 블록, exit 3 처리 표, 상한 표.
- `skills/issue-merge/references/verify-and-close.md`: 상한 서술을 4단계로.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: 번들 재생성.

## 검증

- `node --test skills/issue-merge/scripts/*.test.mjs scripts/*.test.mjs`: 54/54 통과 (`after/03-tests.txt`). 변경 전 기준선은 35/35.
- `node scripts/build-phase-capability-bundle.mjs --check`: closure 42/42, 3 copies match. `sh scripts/check-shared.sh`: 4 copies match (`after/04-bundle-check.txt`).
- 실제 `codex debug models` 카탈로그로 해석 결과를 확인했습니다 (`after/02-ladder.txt`).
- 코드 리뷰(issue-review, 구현 세션과 분리된 서브에이전트) 4회. 1~3회차 지적은 모두 반영했습니다: `--dry-run` 거부, codex 샌드박스에 git 공통 디렉터리 추가, claude 의 commit·push·merge 차단, HEAD·MERGE_HEAD 가드와 되돌릴 sha 안내. 최종 회차 결과는 critical 0 / high 0 / medium 0 / low 2 입니다.

## 남은 이슈

- `resolver run` 이 실제 모델로 충돌을 해소하는 end-to-end 실행은 돌리지 않았습니다. CLI 인자와 동작은 가짜 CLI 로 검증했습니다.
- (low) 외부 CLI 실행에 타임아웃이 없어, CLI 가 멈추면 issue-merge 도 같이 멈춥니다.
- (low) claude 의 `--disallowedTools` 패턴은 `git -C . commit` 같은 형태를 막지 못합니다. 실행 뒤 HEAD 가드가 실패로 잡습니다.
- (low) 커밋한 뒤 다른 브랜치로 옮기는 드문 경우, 안내하는 `reset --hard` 가 엉뚱한 브랜치를 되돌릴 수 있습니다. 안내 명령의 경로도 따옴표로 감싸지 않습니다.
- (low) `--runner` 를 명시하면 설치 여부를 확인하지 않습니다.
- analyst·critic 모델과 `herdr-orch` 의 merge 실행 사다리는 이번 범위 밖입니다.
