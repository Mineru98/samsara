# 워크트리 인벤토리와 해결 판정

## 1. 수집

```bash
node <skill>/scripts/issue-merge.mjs inventory
```

아래 셋은 자동으로 빠진다. 물어보지 않는다.

- 기본 브랜치의 주 체크아웃
- 이 스킬이 만든 `.issue/merge/**` 보조 트리
- **기본 브랜치보다 앞선 커밋이 없는 워크트리** — 합칠 변경이 없으므로 판단할 것도 없다

### 출력 필드

```text
count           merge 후보 수
worktrees       후보 목록
excludedCount   자동으로 제외된 수
excluded        제외 목록 — { path, branch, reason }
noCi            이 저장소의 CI 유무 설정 — true(CI 없음) / false(CI 있음) / null(미정, 기본값)
trackerAuth     트래커 확인 성공 여부. ghAuth 는 gh 확인 성공 여부
trackerError    trackerAuth 가 false 인 이유 — TIMEOUT / QUERY_FAILED / AUTH_FAILED / NOT_INSTALLED(gh 없음) / CONFIG_MISSING, 성공이면 null. ghError 도 같다
```

`trackerError`·`ghError` 가 `TIMEOUT`·`QUERY_FAILED` 면 로그인 문제가 아니다. 로그인을 다시 권하지 말고 네트워크·gh 상태를 확인한 뒤 다시 실행한다.

후보 하나하나는 이렇게 생겼다.

```text
path            워크트리 경로 (실제 절대 경로)
display         보고에 쓸 경로 — children 이면 상대, sibling 이면 절대
branch          브랜치 이름
issue           브랜치에서 추론한 이슈 번호 (null 이면 연결 불명)
issueState      OPEN / CLOSED
issueError      이슈 조회 실패 사유 — NOT_FOUND / NOT_ISSUE / TIMEOUT / QUERY_FAILED, 성공·미조회면 null
pr              { number, state, isDraft, mergeable } 또는 null(PR 없음·조회 실패)
prError         PR 조회 실패 사유 — TIMEOUT / QUERY_FAILED. null 이면 pr:null 은 PR 이 없다는 뜻
checks          pass / fail / pending / none(check 0개) / null(조회 실패)
ciGate          CI 판정 — pass / no-checks / ask / hold. PR 이 없거나 gh 미로그인이면 null. 아래 `CI 판정` 참고
evidence        { dir, before, after, report }
ahead           기본 브랜치 대비 앞선 커밋 수
changedFiles    기본 브랜치와의 diff 파일 목록
overlapsWith    같은 파일을 건드린 다른 브랜치들
```

### 커밋 0개 워크트리는 왜 자동으로 빼는가

`ahead` 가 `0` 이면 기본 브랜치에 없는 커밋이 하나도 없다는 뜻이다. merge 해도 아무 변화가 없으니 후보가 될 수 없다. 세션 도구가 만들어 두고 쓰지 않은 트리, 이미 정리된 prunable 트리, 방금 만들고 아직 손대지 않은 트리가 여기 해당한다.

**`ahead` 가 `null` 인 것은 다르다.** 조회에 실패했다는 뜻이지 "0 개"가 아니다. 모르는 것을 제외하지 않으므로 후보로 남고, 아래 판정 단계에서 사람이 본다.

제외한 목록은 버리지 않고 `excluded` 로 남는다. 회차 보고에 한 줄로 남겨 무엇을 걸렀는지 드러낸다.

```text
제외   worktree-cc-20260726-044434  기본 브랜치보다 앞선 커밋이 없음
```

### issue 가 null 인 경우

여기까지 남았다는 것은 **커밋은 있는데 이슈를 못 찾았다**는 뜻이다. 브랜치 이름에 이슈 번호가 없거나 형식이 맞지 않는다. 숫자 앞은 `/` 나 `_` 여야 인식된다 — `fix/59-login` 은 되고 `fix-59-login` 은 안 된다.

이런 워크트리는 **통합 대상에서 제외하되 사용자에게 묻는다.** 실제 작업이 들어 있으므로 조용히 버리면 안 된다. 목록을 먼저 보여주고 묻는다. 추측으로 이슈를 붙이지 않는다.

```text
질문 — issue-merge 2단계(워크트리↔이슈 매핑 확인)
위 워크트리는 커밋은 있는데 연결된 이슈를 찾지 못했습니다. 어떻게 할까요?

1. 이번에는 건너뛴다 (권장)   통합 대상에서 빼고 다음 회차로 넘깁니다
2. 이슈 번호를 알려준다        번호를 직접 알려주시면 후보에 넣습니다
3. 이슈 없이 포함              이슈 연결 없이 merge 후보로 넣습니다. 해결 판정은 못 합니다

번호로 답해 주세요.
```

형식은 `references/ask.md` 3절을 따른다.

## 2. 이슈 내용 확인

후보마다 이슈 본문을 실제로 읽는다. 제목만 보고 판단하지 않는다.

```bash
gh issue view <번호> --json number,title,state,body,labels,comments
```

특히 **완료 기준**을 뽑아낸다. 3단계 판정의 기준이 된다. 완료 기준이 본문에 없으면 코멘트에서 찾고, 그래도 없으면 그 사실을 기록한다(판정을 못 한다는 뜻이다).

## 3. 해결 여부 판정

**증거로만 판정한다.** 다음은 근거가 아니다.

- 커밋 메시지에 "이슈 해결"이라고 쓰여 있음
- PR 제목이 이슈 제목과 같음
- 브랜치가 존재함

근거가 되는 것은 이것뿐이다.

```text
1. 이슈의 완료 기준 각 항목에 대응하는 증거 파일이 있는가
   - 프론트엔드: before/after webp 가 짝을 이루고, after 에 변경 구간 박스가 있는가
   - 백엔드: before/after 측정 원본이 같은 조건으로 재현됐는가
2. 이슈에 그 증거가 렌더링된 코멘트가 실제로 달려 있는가
3. PR 이 있고 `ciGate` 가 `pass` 또는 `no-checks` 인가
```

### CI 판정

`ciGate` 는 `checks` 와 저장소 설정(`<repo>/.issue/settings.json`, bare 저장소는 `<git-common-dir>/samsara/settings.json`)의 `merge.noCi` 로 정해진다.

```text
pass        모든 check 통과
no-checks   check 0개 + CI 없음(noCi: true). 실패가 아니라 검사 없음이다. merge 근거는 base-tree 누적 검증과 이슈 증거다
ask         check 0개 + 설정 미정. 아래 질문을 한 번만 한다
hold        check 실패·진행 중·조회 실패, 또는 CI 있음(noCi: false)인데 check 0개. merge 후보에서 뺀다
```

check 가 하나라도 있으면 설정은 판정에 쓰이지 않는다. 실패한 check 는 언제나 `hold` 다.

`ask` 인 PR 이 있으면 판정 표보다 먼저 묻는다. 여러 PR 이 `ask` 여도 저장소 설정이라 한 번만 묻는다.

```text
질문 — issue-merge 3단계(증거 기반 해결 여부 판정 → merge 후보 확정)
이 저장소에는 GitHub CI 가 없어 PR check 가 0개인가요?

1. CI 없음 · 설정에 기록 (권장)   check 0개를 검사 없음으로 보고 진행합니다. 다음부터 묻지 않습니다
2. CI 없음 · 이번만               이번 실행만 검사 없음으로 진행합니다. 다음에 다시 묻습니다
3. CI 있음 · 설정에 기록          check 0개 PR 을 보류합니다. 다음부터 묻지 않습니다
4. CI 있음 · 이번만               이번 실행만 check 0개 PR 을 보류합니다

번호로 답해 주세요.
```

```bash
node <skill>/scripts/issue-merge.mjs ci --set none      # 1번
node <skill>/scripts/issue-merge.mjs ci --set present   # 3번
```

2번·4번은 기록하지 않고 이번 판정에서만 `ask` 를 `no-checks` / `hold` 로 읽는다.

판정 결과를 **항목별 마크다운 표**로 정리해 사용자에게 보여준다.

| 이슈 | 브랜치 | 증거 | PR | CI | 판정 |
| --- | --- | --- | --- | --- | --- |
| #16 | `fix/16-login-redirect` | b2/a2 ✓ | #101 | pass | 해결 — merge 후보 |
| #21 | `feat/21-search-filter` | b1/a1 ✓ | #102 | pass | 해결 — merge 후보 |
| #53 | `fix/53-n-plus-one` | b1/a1 ✓ | #103 | pass | 해결 — merge 후보 |
| #64 | `feat/64-export-csv` | b0/a1 ✗ | #104 | pass | 보류 — before 없음 |

표는 번호만 쓴다. **표 아래에 링크 목록을 따로 붙인다.**

```text
- [#16 로그인 후 리디렉트 실패](https://github.com/owner/repo/issues/16) · [PR #101](https://github.com/owner/repo/pull/101) · `.issue/worktrees/16-login-redirect`
- [#64 CSV 내보내기](https://github.com/owner/repo/issues/64) · [PR #104](https://github.com/owner/repo/pull/104) · `/Users/me/work/repo-issue-64`
```

주소는 `issueUrl` / `pr.url` 을, 경로는 `display` 를 그대로 쓴다.

`resolved: false` 인 것은 후보에서 뺀다. 사유를 반드시 남긴다. 사용자가 "그래도 넣자"고 하면 넣되, 계획 문서에 예외임을 기록한다.

## 4. 충돌 후보 파악

`overlapsWith` 가 비어 있지 않은 브랜치들은 merge 순서가 결과를 바꿀 수 있다.

```text
fix/16-login-redirect  ↔  feat/21-search-filter   (src/shared/api.ts)
```

**이건 "같은 파일을 건드렸다"는 사실일 뿐 실제 충돌이 아니다.** 같은 파일의 다른 곳을 고쳤으면 깨끗이 합쳐진다.
충돌 보고에서 겹침은 `file-overlap` 단계이고, preflight 가 확정하기 전까지 `confirmed` 가 아니라 `potential` 이다(`merge-plan.md` 의 `충돌 보고와 분류`).
여기서 판단하지 말고, 4단계의 `preflight` 로 실제 충돌을 확정한 뒤에 순서를 정한다.

반대로 `overlapsWith` 가 비어 있어도 안심하지 않는다. 파일 이름이 겹치지 않아도 rename·삭제가 얽히면 충돌한다.
**후보 전부를 preflight 에 넣는다.** 이 목록은 어디를 먼저 볼지 정하는 힌트일 뿐이다.

세부는 `merge-plan.md` 2절.

## 5. 이미 닫힌 이슈 / 이미 merge 된 PR

- `issueState: CLOSED` 인데 워크트리가 남아 있으면 정리 대상이다. merge 하지 않고 넘긴다. 제거 여부는 `verify-and-close.md` 6절의 정리 질문에서 한 번에 묻는다. 여기서 따로 묻지 않는다.
- `pr.state: MERGED` 면 다시 merge 하지 않는다. 정리 전에 `verify-and-close.md` 5.1절에서 이슈 종료와 진행 라벨을 확인한다.
- merge commit 방식으로 밖에서 merge 된 워크트리는 앞선 커밋이 없어 `excluded` 에 들어간다. 이것까지 포함한 정리는 `verify-and-close.md` 6절의 `cleanup-merged` 가 한다.
- `pr: null` 인데 증거는 충분하면 `issue-end` 로 PR 을 먼저 만들라고 안내한다. 이 스킬이 PR 을 만들지는 않는다.

## 6. 사용자 확인

후보 목록을 확정하기 전에 한 번 보여주고 승인받는다. `excludedCount` 가 0 이 아니면 무엇을 자동으로 걸렀는지도 함께 보여준다.

```text
후보   #16 #21 #53
제외   3개 — 기본 브랜치보다 앞선 커밋이 없어 합칠 것이 없습니다

질문 — issue-merge 3단계(증거 기반 해결 여부 판정 → merge 후보 확정)
위 3개를 이번 통합 대상으로 잡았습니다. 진행할까요?

1. 이대로 진행 (권장)   #16 #21 #53 을 통합 대상으로 확정합니다
2. 일부 제외            뺄 대상을 직접 알려주세요
3. 보류분도 포함         증거가 없는 것도 넣습니다. 계획에 예외로 기록됩니다
4. 중단                 여기서 멈춥니다. 아무것도 바뀌지 않습니다

번호로 답해 주세요.
```

**후보가 0개이거나 모두 이미 merge 됐으면 merge 후보 확정은 생략한다.** `verify-and-close.md` 5.1절의 `sync-base`·`external-merged` 를 실행한다. 이 스킬이 merge 한 건의 미완료 검증·close 는 해당 절의 재개 절차로 넘기고, 외부 종료와 라벨 보정은 각각 확인받는다. 이후 `cleanup-merged` 로 정리하고(0단계에서 만든 base-tree 도 치운다. 다른 세션이 쓰고 있을 수 있어 `base-tree --remove` 로 강제하지 않는다), 결과 표와 제외 사유를 보고한다. 이미 merge 된 PR 에 대해 새 merge 계획을 세우거나 서브에이전트를 띄우지 않는다.
이때도 보고 끝에 `현재 단계 — issue-merge 3단계(증거 기반 해결 여부 판정 → merge 후보 확정) · 후보 0건으로 종료` 를 남긴다.
