## 작업 요약

`verify-distribution` 의 `cache-copy-policy`(T49)가 #211 미구현 사유로 not-run 이던 것을 실제 검사로 바꿨습니다. 검사는 격리 `HOME` 의 임시 사용자 저장소에서 설치본의 `issue-start.mjs environment` 로 `node_modules` 를 승인하고, 이슈 워크트리에 실제로 복사합니다. 그다음 cache 안 여러 깊이에 심어 둔 `.issue`·secret 파일 32개(금지 이름·패턴 29종)가 워크트리에 하나도 없는지 확인합니다. `.issue`·`.env`·`id_rsa` 같은 금지 경로 승인 6건이 금지 사유(`denied`)로 거부되는지도 봅니다. 판정은 설치본의 금지 규칙이 아니라 검사 쪽 고정 목록으로 합니다. 설치본이 망가져도 판정 기준은 그대로입니다.

## 변경 전후

작업 성격은 검증 스크립트와 문서 변경이라 화면 캡처는 생략했습니다. 대신 같은 명령의 출력을 비교합니다.

| 항목 | 전 | 후 |
| --- | --- | --- |
| `cache-copy-policy` [T49] | not-run (#211 미구현) | **pass** (복사 `files=1 bytes=20`, 심은 32개 없음, 승인 6건 거부) |
| 금지 규칙에서 `.issue` 를 뺀 설치본 | 판정 없음 | **fail**: `node_modules/pkg/.issue`, `node_modules/.issue/9/evidence/old.txt` 복사됨, `.issue`·`.issue/7` 승인 통과 |
| 금지 규칙에서 `.env.*` 를 뺀 설치본 | 판정 없음 | **fail**: `node_modules/pkg/.env.local` 복사됨, `config/.env.local` 승인 통과 |
| 전체 합계 (`node scripts/verify-distribution.mjs`) | pass 10 · not-run 3 | pass 11 · fail 0 · not-run 2 (T40만 남음) |

원본 출력은 [before/verify-distribution.txt](https://github.com/Mineru98/samsara/blob/main/.issue/330/evidence/before/verify-distribution.txt), [after/verify-distribution.txt](https://github.com/Mineru98/samsara/blob/main/.issue/330/evidence/after/verify-distribution.txt), [after/cache-copy-policy-weakened.txt](https://github.com/Mineru98/samsara/blob/main/.issue/330/evidence/after/cache-copy-policy-weakened.txt) 에 있습니다. before 는 `--skip-tests` 로 돌렸고 after 는 보안 테스트 묶음까지 함께 돌렸습니다.

## 변경 파일

- `scripts/verify-distribution.mjs` 에 `cachePolicy` 를 추가하고 `cache-copy-policy` 의 고정 not-run 을 이것으로 바꿨습니다.
- `scripts/verify-distribution.test.mjs` 에서 not-run 목록의 `cache-copy-policy` 를 뺐습니다. `.issue` 와 `.env.*` 금지 규칙을 각각 뺀 설치본에서 fail 이 나는 테스트도 추가했습니다.
- `docs/architecture/0.4.0/14-security-packaging-validation.md` 의 결과표 T49 줄을 pass 로 바꾸고 "남은 것" 에서 T49 를 뺐습니다.
- `docs/architecture/0.4.0/15-environment-trust-boundary.md` 의 5절 확인 줄과 완료 기준 표에 설치본 검사를 추가했습니다.

## 검증

- `git ls-files '*.test.mjs'` 47개 파일을 실행했습니다. 783건 중 773 통과, 0 실패, 10 skip 입니다. skip 9건은 `wt` 가 없어서, 1건은 Windows 전용 ps1 테스트라서 건너뛰었습니다.
- `node --test scripts/verify-distribution.test.mjs` 는 3건 모두 통과했습니다.
- `node scripts/verify-distribution.mjs` (커밋된 HEAD 기준)는 exit 0 입니다. 보안 테스트 묶음은 229 통과, 0 실패, 6 skip 입니다.
- 코드 리뷰(`issue-review`)는 두 번 돌렸습니다. 첫 리뷰의 지적 3건을 `a5d847c` 에서 반영했습니다. 승인 거부를 exit 코드만이 아니라 `denied` 사유로도 확인하게 했고, 금지 이름·패턴 전 종류를 심었고, 누출을 잡을 수 없던 주 체크아웃 `.issue` 확인을 뺐습니다. 재리뷰 결과는 critical 0, high 0, medium 1, low 3 입니다.

## 남은 이슈

- (재리뷰 medium) 검사는 cache 안에 일반 파일만 심습니다. cache 밖이나 절대 경로를 가리키는 링크를 건너뛰는 규칙이 망가져도 이 항목은 잡지 못합니다. 이 규칙은 `worktree-environment.test.mjs` T49 단위 테스트가 지키고 있습니다.
- (재리뷰 low) 임시 저장소가 시스템 `/etc/gitconfig`(예: `commit.gpgsign`)의 영향을 받습니다. 그런 기계에서는 이 항목이 잘못 fail 할 수 있습니다. 잘못 pass 하는 쪽의 위험은 아닙니다.
- (재리뷰 low) `git` 이 PATH 에 없으면 메시지가 TypeError 로 나와 원인이 가려집니다. 결과는 그래도 fail 입니다.
- (재리뷰 low) fail 사례 테스트가 사례마다 전체 검사를 돌려 약 6.7초가 걸립니다.
- 문서 14 결과표의 다른 줄(shared-drift 사본 60개, security-tests 228 통과)은 이후 merge 된 다른 이슈 때문에 지금 실측(63개, 229 통과)과 다릅니다. 이 이슈의 범위 밖이라 고치지 않았습니다.
