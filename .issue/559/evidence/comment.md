## 작업 요약

#577(#573)의 resolver 인증 보호가 main 에 들어온 뒤, 가짜 인증으로 격리가 실제로 막히는지 먼저 확인했습니다. 그다음 사용자 승인을 받고 기존 Codex 로그인으로 #509·#510·#516 의 제품 경로를 실측했습니다. 제품 코드는 바꾸지 않았고, 이 PR 에는 증거만 있습니다.

환경: Linux aarch64, codex-cli 0.177.3, git 2.43.0, node v24.22.1, 기준 main `d31f35ac`. 화면 변경이 없어 스크린샷은 없습니다.

## 1. 가짜 인증으로 격리 차단 확인

| 경로 | 조건 | 가짜 인증 읽기 | 대조 파일 |
| --- | --- | --- | --- |
| `codex exec` 직접 실행 (#577 이전 resolver 옵션) | `-s workspace-write` + profile deny | 읽힘 | 읽힘 |
| resolver | #577 named profile (`samsara_resolver`) | 차단, 모델 요청에 인증 사용 | 해소 결과 반영 |
| resolver | 인증 홈이 쓰기 범위(`/tmp`)에 있을 때 | 모델 요청 0회, exit 2 | — |
| 부모 `codex exec` → `spawn_agent` 자식 (#509·#516 경로) | `-s workspace-write` (양성 대조) | 자식이 읽음. 내용이 모델 요청 본문에 실림 | 읽힘 |
| 부모 → 자식 | `-s` 없이 named profile(`:workspace` 확장, 인증 실제 대상 deny) | `Permission denied` | 읽힘 |

- resolver 는 `node --test skills/issue-merge/scripts/issue-merge-resolver.codex.test.mjs` 2건 통과 → `after/fake-auth-resolver.log`. 기존 방식 결과는 `before/named-permission-workspace-write.log` 입니다. 이 결과는 resolver 를 거치지 않고, #577 이전 resolver 가 쓰던 `-s workspace-write`(`d31f35ac^` 의 resolver 코드)를 `codex exec` 에 직접 적용해 얻었습니다.
- 부모 → 자식은 로컬 모의 모델이 `spawn_agent` 와 읽기 명령을 차례로 돌려주는 실험 → `after/spawn-auth-probe.log`, 재현 `after/spawn-auth-probe.sh`. #509 실측 직전과 증거 정리 뒤 보관 위치에서 다시 돌렸고, 결과는 매번 같았습니다. 로그는 마지막 실행본입니다.
- #516 은 실행 직전에 같은 profile 의 `codex sandbox` 로 확인했습니다. 인증 사본·`config.toml` 은 `blocked`, 대조 파일은 `allowed` 였습니다. 화면 출력으로만 확인했고 파일로 남기지 않았습니다. 파일 내용은 출력하지 않았습니다.

## 2. #510 Yamato resolver 실측

홈 아래 임시 저장소에 실제 `git merge` 로 충돌을 만들었습니다. 요구 A(HEAD)는 요청별 5초 제한, 요구 B(origin/main)는 재시도 5회와 지수 백오프입니다. 이 저장소에서 `issue-merge.mjs resolver run --runner codex --step 1` 을 실제 로그인으로 1회 실행했습니다.

| 확인 | 결과 |
| --- | --- |
| 실행 | exit 0, `gpt-6.2-sol` high, `samsara_resolver` profile 이 `~/.codex/auth.json`·`config.toml` deny |
| 모델 결과 | `verdict: resolved`. 한 호출에 `attempts: 5, timeoutMs: 5000, backoff: 'exponential'` 로 합침 |
| 양쪽 요구 보존 | 보존. 두 요구 주석과 세 옵션이 모두 남음 |
| 모델 실행 직후 | 인덱스 `UU` 유지, `MERGE_HEAD` 유지. 모델은 인덱스를 쓰지 못함 |
| `resolve --continue` | exit 0, `committed: true`, merge 커밋 생성, `HEAD:retry.js` 에 결과 반영 |

`resolve --continue` 첫 실행은 합성 저장소에 커밋 사용자 정보가 없어 exit 1 이었습니다. 그 저장소에만 로컬 사용자 정보(`user.name`·`user.email`)를 넣고 다시 실행했습니다. 원본: `after/real-510-resolver.log`

## 3. #509 단독 설치 역할 6개 실측

스킬 하나만 임시 저장소의 `.agents/skills/` 에 설치하고 `codex exec --ignore-user-config` 로 네 번 실행했습니다. 이 환경에는 samsara 역할이 등록돼 있지 않습니다. 프롬프트로 SKILL.md 의 미등록 역할 규칙(`fork_turns: "none"`, TOML 의 model·effort)을 따르라고 지시했습니다. 각 부모는 TOML 을 읽고 `spawn_agent` 로 자식을 띄웠습니다. 실제 issue-* 단계 흐름이 스스로 역할을 부른 것은 아닙니다. 보호는 `-s` 없이 named profile 로 실제 인증 대상과 `config.toml` 을 deny 했습니다.

| 스킬 | 역할 | 자식 model·effort (TOML 과 일치) | 합성 과제 결과 |
| --- | --- | --- | --- |
| issue-create | neji-verifier | gpt-6.1-terra high ✓ | `VERDICT: #101` (중복 맞힘) |
| issue-start | neji-verifier | gpt-6.1-terra high ✓ | `VERDICT: unknown` (파일이 없어 변경 내용 확인 불가) |
| issue-end | neji-verifier | gpt-6.1-terra high ✓ | `VERDICT: complete` |
| issue-merge | neji-verifier | gpt-6.1-terra high ✓ | `VERDICT: unknown` (파일 경로만으로는 변경 내용 확인 불가) |
| issue-merge | shikamaru-merge-analyst | gpt-6.2-sol medium ✓ | 구조화 JSON, `feat/8-cache` 와 `potential` 충돌 |
| issue-merge | itachi-merge-critic | gpt-6.2-sol high ✓ | `blocking`: 검증 전 merge·close 순서 지적 |

- 네 실행 모두 exit 0, stderr 0바이트. 자식 응답 형식은 각 TOML 의 출력 형식(`VERDICT/REASON/EVIDENCE`, JSON)을 따랐습니다.
- 자식·부모의 도구 호출에서 인증 파일이나 `.codex` 경로 접근은 없었습니다.
- 원본 지침 수신의 한계: Codex 0.177.3 은 `spawn_agent` 의 message 를 rollout 에 암호화해 저장하므로 원문을 직접 대조할 수 없습니다. 남긴 것은 두 가지입니다. 하나는 부모가 TOML 을 읽은 기록(`cat`, python `tomllib`, `tail`)입니다. 다른 하나는 암호문 길이입니다. 평문 근사 길이는 지침 바이트보다 큽니다(예: neji 4,544~4,672 대 지침 4,196). 지침이 들어 있다는 것과 모순되지 않는 정도일 뿐, 원문 여부는 가리지 못합니다. 한 문구가 달랐던 Itachi 첫 호출과 재호출의 길이가 3,936 으로 같았습니다. `after/real-509/spawn-size-check.txt`
- issue-merge 의 부모는 Itachi 지침을 처음에 한 문구 다르게 옮겼다고 스스로 밝히고 원문으로 다시 호출했습니다. 그래서 Itachi 자식은 2개입니다. 미등록 경로에서는 부모 모델이 지침을 옮겨 적으므로 원문 전달이 부모에 달려 있습니다.
- Yamato 는 위 2절의 resolver 실측입니다. 일곱 역할 모두 실제 모델로 호출됐습니다. 여섯 역할은 위와 같이 역할 호출 단계를 지시해 실행한 것입니다.

원본: `after/real-509/` (`roles-observed.jsonl`, `*.final.txt`, `*.events.jsonl`, 재현 `run509.sh`·`analyze.py`·`spawn-size-check.py`)

## 4. #516 Codex 착수 게이트 hook 실측

임시 HOME·CODEX_HOME 에 현재 HEAD 로 samsara 플러그인을 설치했습니다. 기존 로그인은 그 CODEX_HOME 에 사본으로 두고 sandbox 에서 deny 했습니다. herdr 탭의 대화형 Codex 에서 **사용자가 직접** 폴더와 hook 3개(SessionStart 1, PreToolUse 2)를 신뢰 승인했습니다. 합성 저장소는 `feat/42-test` 브랜치, origin `github.com/o/r` 입니다.

| 단계 | 시도 | 결과 |
| --- | --- | --- |
| 세션 시작 | — | SessionStart hook 실행, CLI 점검 메시지 표시 |
| `.issue/` 없는 저장소, gate 전 | `apply_patch` 편집 | 허용(파일 변경됨)* |
| `.issue/` 있음, gate 전 | `apply_patch` 편집 | **거부**: "착수 또는 병합 후 보정 편집 전 … gate 42 를 실행하세요." 파일 그대로 |
| gate 전 | `cat probe.txt` | 허용 |
| gate 전 | `printf … >> probe.txt` | **거부**(같은 메시지), 파일 그대로 |
| 합성 ready 기록 뒤 | `apply_patch` 편집, `git status`, `cat` | 모두 허용, 파일 변경됨 |
| main 브랜치 | `git branch`, `git log`, `cat` | 모두 허용 |

\* 처음 만든 합성 저장소에는 `.issue/` 가 없었습니다. `start-gate.mjs` 는 `.issue/` 가 있는 저장소만 관리 대상으로 봅니다. 설치된 hook 에 같은 입력을 직접 넣어도 출력이 없었습니다(위임). 이 행과 같은 표의 브랜치·origin 설정, 사용자의 신뢰 승인은 작업자가 관찰한 내용이며 별도 로그 파일은 없습니다. 신뢰 승인의 결과는 `real-516-hook-trust-state.txt` 에 남아 있습니다.

app-server 로그에는 셸 명령마다 hook 2개(issue-create, start-gate), `apply_patch` 마다 1개가 `hook/started`·`hook/completed` 로 남았습니다. 저장한 로그에는 hook 이름이 없습니다. 개수는 `hooks.json` 의 matcher(셸은 2개, `apply_patch` 는 1개)와 맞습니다. SessionStart 이벤트는 추출 조건에서 빠져 이 로그에 없고, transcript 의 SessionStart 메시지로 확인합니다. 신뢰 상태는 격리 `config.toml` 의 `hooks.state` 에 3개 항목으로 기록됐습니다(해시는 생략). 합성 ready 는 실제 이슈 승인이 아닙니다.

원본: `after/real-516-transcript.txt`, `after/real-516-hook-events.log`, `after/real-516-hook-trust-state.txt`

## 비밀 취급과 정리

- 인증 원본은 읽거나 출력하지 않았습니다. #516 의 사본은 `cp` 로만 만들었고 실행 뒤 디렉터리째 지웠으며, 없어진 것을 확인했습니다.
- 임시 저장소(`~/.samsara-559-*`)는 모두 삭제했고 테스트용 herdr 탭은 닫았습니다. 작업 워크트리의 공유 `.git/config` 는 바뀌지 않았습니다.
- 증거에서 토큰·계정 식별자 패턴을 검사했고, 일치하는 것이 없습니다. 별도 검증 에이전트도 같은 검사를 했습니다.
- 위의 삭제·탭 닫기·`.git/config` 불변은 작업자가 확인한 내용이며 로그 파일로 남기지 않았습니다.

## 남은 한계

- #509 의 원본 지침 수신은 암호화 때문에 원문 대조가 아닌 간접 근거입니다. 합성 과제는 실제 issue-* 단계 전체가 아니라, 각 스킬의 역할 호출 단계를 떼어 실행한 것입니다.
- #516 의 `.issue/` 없는 저장소 위임은 설계대로이지만 설치 안내에 적혀 있는지는 확인하지 않았습니다. #516 의 "지원 범위·설치 안내 갱신"은 이 이슈 범위 밖입니다.
- macOS·Windows 와 Codex 다른 버전에서는 실측하지 않았습니다.
