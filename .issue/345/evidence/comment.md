## 작업 요약

issue-start 는 `commit-check` 가 `requiresApproval: false` 를 내면 묻지 않고 커밋합니다. 그런데 검사하지 못한 파일이 있을 때, 민감 파일명일 때, staged 가 비어 있을 때도 통과로 보고하고 있었습니다. 이번 수정으로 이 세 경우는 통과로 보고하지 않습니다. 파일 이름에 든 토큰도 출력에서 가립니다.

## 변경 전후

QA cycle 1 의 `sec-01`·`sec-02`·`sec-16` 스크립트와 explore I3·D06 재현 스크립트를 수정 전(`3887eae`)과 수정 후(`a04150d`)에 같은 방식으로 실행했습니다. CLI 변경이라 화면 캡처는 없고, 원본 출력을 증거로 남겼습니다.

| 결함 | 재현 | 전 | 후 |
| --- | --- | --- | --- |
| D05 | `sec-02` P2 (범위 안 UTF-16 토큰 파일) | `clean-within-scanner-scope`, `requiresApproval=false` | **`unknown`, `requiresApproval=true`** |
| D05 | `sec-01` D (UTF-16) | `clean-within-scanner-scope` | **`unknown`** |
| D06 | `sec-02` P4 (범위 안 `.npmrc`) | `in-scope`, `requiresApproval=false` | **`sensitive`, `confirmed-policy-violation`** |
| D06 | D06 재현 (`.npmrc`·`.git-credentials`·`.aws/credentials`·`terraform.tfvars`·`kubeconfig`·`.kube/config`) | `configuration`/`unknown`, cache 거부와 불일치(`tfvars`·`kubeconfig` 는 cache 도 허용) | **6개 모두 `sensitive`, cache 도 6개 모두 거부** |
| D07 | `sec-02` P9 (파일 이름에 토큰) | 출력에 토큰 1건 | **0건** (`[REDACTED]`) |
| D08 | explore I3 (커밋 뒤 빈 staged) | `clean-within-scanner-scope`, `requiresApproval=false` | **`no-changes`, `targets=0`, `requiresApproval=true`** |
| 유지 | `sec-16` W1~W5, `sec-02` P5~P8, `sec-01` 양성 대조 | - | 변화 없음 |

원본 출력은 [before-qa.txt](https://github.com/Mineru98/samsara/blob/fix/345-issue-345/.issue/345/evidence/before-qa.txt), [after-qa.txt](https://github.com/Mineru98/samsara/blob/fix/345-issue-345/.issue/345/evidence/after-qa.txt) 이고, 실행 스크립트는 같은 폴더의 `run-qa.sh` 입니다.

## 변경 파일

- `tools/shared/commit-check.mjs`. 민감 이름 규칙 `isSensitiveName` 을 이 파일에 두고 export 합니다. `.npmrc`·`.git-credentials`·`.pypirc`·`kubeconfig`·`*.tfvars` 와 인증 디렉터리 `.ssh`·`.aws`·`.gnupg`·`.kube` 를 포함합니다. notScanned 가 있으면 `unknown`, 변경이 없으면 `no-changes` 를 내고 `secrets.targets` 를 추가했습니다. 출력은 `redact` 를 거칩니다.
- `tools/shared/worktree-environment.mjs`. cache 거부가 `isSensitiveName` 을 쓰고, 비밀이 아닌 금지 이름(`.issue`·`.git`·`.claude`·`.codex`·`.omc`)과 개인 키 사본 앞부분 일치(`id_rsa*`)만 따로 둡니다.
- `skills/{issue-start,issue-end}/scripts/` 사본과 capability bundle 3개는 빌드로 재생성했습니다.
- `skills/issue-start/scripts/commit-check.test.mjs`. D05~D08 테스트 4개를 추가했습니다. 수정 전 코드에서는 4개 모두 실패합니다.
- `scripts/verify-distribution.test.mjs`. `.env.*` 금지 규칙을 일부러 깨 보는 위치가 `commit-check.mjs` 로 옮겨져서 그 위치를 고쳤습니다.
- `skills/issue-start/references/implementation.md`, `README.md`. status 목록에 `no-changes`·`targets` 를 추가하고, notScanned 가 승인을 요구한다는 점을 반영했습니다.

## 검증

- `node --test $(git ls-files '*.test.mjs')`: 899건 중 통과 888, 실패 0, 건너뜀 11(Worktrunk·pwsh 없음).
- `sh scripts/check-shared.sh`: 사본 64개 일치. `node scripts/build-phase-capability-bundle.mjs --check`: closure 92/92, 번들 3개 일치.
- `sec-01`·`sec-02`·`sec-16`, explore I3, D06 재현을 수정 전후로 실행했습니다(위 표).
- 코드 리뷰(issue-review)는 3회 진행했습니다. 1·2회차의 medium 지적 3건은 고쳤습니다. 개인 키 사본의 cache 거부가 좁아진 문제, `src/credentials/` 오탐, `id_rsa_parser.js`·`.docker/` 오탐입니다. 최종 결과는 critical 0, high 0, medium 0, low 2 입니다.
- 완료 기준 7번 "독립 QA(fe-qa) 재검증" 은 이 세션에서 하지 않았습니다. 수정과 독립된 QA 세션이 해야 합니다.

## 남은 이슈

- (low) commit-check 는 `.docker/config.json` 과 개인 키 사본(`id_rsa.bak`)을 민감 경로로 보지 않고, cache 는 거부합니다. `src/id_rsa_parser.js`, `.docker/php/Dockerfile` 같은 일반 소스의 오탐을 피하려고 이렇게 나눴습니다. 키 내용 자체는 `private-key` 내용 규칙이 찾습니다.
- (low) cache 가 이제 `.env.example`·`.sample`·`.template`·`.dist` 를 복사합니다. commit-check 와 같은 `.env` 규칙을 쓰게 된 결과이고, 이 템플릿 파일들은 비밀을 담지 않는 관례입니다.
- (판단) 삭제만 staged 된 변경은 `targets=0` 이지만 `clean-within-scanner-scope` 입니다. 추가된 줄이 없으면 secret 이 새로 들어올 수 없기 때문입니다.
- `scripts/verify-distribution.mjs` 의 `CACHE_DENIED_NAMES` 에는 새로 막는 `kubeconfig`·`*.tfvars` 가 들어 있지 않습니다. 소스 트리의 단위 테스트(D06)가 이를 확인합니다.
