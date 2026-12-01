# 구현과 커밋

`plan.md` 의 작업 계획을 실제로 수행하는 단계다. before 캡처가 끝난 뒤에 시작한다.

## 1. 순서를 지킨다

계획의 변경 목록을 위에서부터 처리한다. 중간에 계획과 다른 판단이 필요해지면 **`plan.md` 를 먼저 고치고** 진행한다. 계획과 구현이 어긋난 채로 끝나면 `issue-end` 가 증거를 대조할 기준을 잃는다.

## 2. 범위를 지킨다

- 이슈에 적힌 것만 고친다. 지나가다 발견한 다른 문제는 고치지 말고 마무리 보고에 한 줄로 남긴다.
- 주변 코드의 포맷·주석·네이밍을 "개선"하지 않는다. 증거 diff 가 지저분해지면 리뷰가 불가능해진다.
- 내 변경이 만든 미사용 import·변수는 지운다. 원래 있던 죽은 코드는 건드리지 않는다.

## 3. 검증

`plan.md` 4번의 검증 방법을 그대로 돌린다. 저장소에 실제로 있는 스크립트를 쓴다.

```bash
cat package.json | grep -A 20 '"scripts"'   # 실제 명령 확인
```

프론트엔드면 lint → type-check → build 순서를 지킨다. 백엔드면 계획에 적은 측정 명령을 돌려 after 수치를 만든다.

**검증이 실패하면 커밋하지 않는다.** 실패한 채로 넘어가면 증거가 거짓이 된다.

## 4. 커밋

이 단계만 사용자에게 묻지 않는다. 그 대신 안전장치를 먼저 통과해야 한다.

```bash
node <skill>/scripts/issue-start.mjs guard --message "<커밋 메시지>"
```

가드를 전부 만족해야 `ok: true` 다.

```text
isLinkedWorktree      링크된 워크트리인가          (주 체크아웃이면 실패)
notOnBaseBranch       기본 브랜치가 아닌가          (main/master 면 실패)
branchHasIssueNumber  브랜치에 이슈 번호가 있는가   (임시 브랜치면 실패)
noClosingKeyword      자동 종료 문구가 없는가       (Closes/Fixes/Resolves #N 이면 실패, --message 를 줄 때만)
```

`noClosingKeyword` 만 실패했으면 묻지 않고 메시지에서 그 문구를 지운 뒤 다시 검사한다.
이슈는 `issue-merge` 가 통합 검증 뒤에 닫으므로 커밋 메시지로 닫지 않는다.

하나라도 실패하면 exit 3 이고 `reason` 이 나온다. 이때는 **커밋하지 말고** 이유를 보고한 뒤 AskUserQuestion 으로 확인을 받는다.

```text
질문: issue-start 8단계(작업 트리 커밋)입니다. 커밋 안전장치가 걸렸습니다(<reason>). 어떻게 할까요?
- 중단하고 워크트리로 이동 (권장)   올바른 워크트리에서 다시 실행합니다
- 이대로 커밋                       지금 브랜치에 그대로 커밋합니다. 기본 브랜치면 되돌리기가 번거롭습니다
- 커밋하지 않고 계속                변경은 그대로 두고 다음 단계로 넘어갑니다
```

```text
질문   issue-start 8단계(작업 트리 커밋)입니다.
       안전장치가 걸렸습니다 — <reason>. 그래도 커밋할까요?
```

가드가 통과해 묻지 않고 커밋할 때도 **전이 보고로 단계는 밝힌다.** 확인을 안 받는 것과 상태를 안 알리는 것은 다르다.

```text
issue-start 8단계(작업 트리 커밋)입니다. 안전장치를 통과해 확인 없이 커밋했습니다.
```

가드가 통과하면 스테이징한 뒤 커밋 전에 범위 대조와 secret 검사를 돌린다.

```bash
git add -A -- ':!.issue'
node <skill>/scripts/issue-start.mjs commit-check {issue_number}
```

출력은 JSON 이다. 보고 전용이라 exit 0 이고, 저장소가 아니거나 git 조회가 실패하면 exit 2 다.

```text
scope.entries[]      path, change, classification, reason, evidence, confidence, requiresApproval
                     classification: in-scope | related | out-of-scope | generated | test | documentation
                                     | evidence | configuration | sensitive | unknown
                     rename 이면 from(원래 경로)과 fromClassification 이 붙고, 원래 경로가 승인 대상이면 그 항목도 승인 대상
secrets.status       clean-within-scanner-scope | suspected-secret | confirmed-policy-violation
                     | scanner-unavailable | unknown | no-changes
                     notScanned 가 하나라도 있으면 unknown, 검사할 변경이 없으면(staged 가 빔) no-changes
secrets.targets      검사 대상 파일 수(삭제 제외)
secrets.scanner      name, ran, scope (무엇을 검사했는지), notScanned (검사하지 못한 파일)
secrets.findings[]   path, line, rule, result (값은 담지 않는다)
requiresApproval     승인이 필요한 경로가 있거나 secrets.status 가 clean 이 아니면 true
```

분류 근거는 이슈 본문의 `영향 범위`(in-scope, `Makefile` 같은 루트 파일과 `skills/*/scripts/x.mjs` 같은 glob 포함), 본문·`plan.md` 가 언급한 경로(related), `.issue/{issue_number}/approved-scope.json`(사용자 승인)뿐이다.
영향 범위가 없는 이슈면 범위를 확정하지 않고 `unknown` 으로 둔다.
secret scanner 는 저장소에 `.gitleaks.toml` 이 있으면 gitleaks 를 쓰고, 그 scanner 를 실행할 수 없으면 `scanner-unavailable` 로 보고한다. 선언이 없으면 내장 패턴으로 추가된 줄을 검사한다.

`requiresApproval` 이 `false` 면 바로 커밋한다. `true` 면 커밋하지 않고 묻는다. 승인 없이 범위 밖 파일을 지우거나 스테이징을 풀지 않는다.

```text
질문: issue-start 8단계(작업 트리 커밋)입니다. commit-check 가 승인이 필요한 변경을 보고했습니다(<경로·분류·이유 요약>, secret <status>). 어떻게 할까요?
- 범위 밖 변경을 빼고 다시 검사 (권장)   제가 해당 경로의 스테이징을 풀고 다시 검사합니다
- 범위에 포함해 커밋                    approved-scope.json 에 경로를 적고 다시 검사한 뒤 커밋합니다
- 커밋하지 않고 멈춤                    변경은 그대로 두고 보고만 합니다
```

secret 의심 항목은 보고에 `path:line` 과 규칙 이름만 쓴다. 값은 질문·코멘트·증거 어디에도 옮기지 않는다.

검사가 통과하면 커밋한다.

```bash
git commit -m "<type>(<scope>): <한 줄 요약>

Refs #{issue_number}"
```

- **`':!.issue'` 를 반드시 붙인다.** 6단계에서 만든 before 증거는 `.gitignore` 예외라 `git add -A` 만 쓰면 그대로 스테이징된다. 구현 커밋과 증거 커밋이 섞이면 리뷰에서 diff 가 읽히지 않는다. 증거는 10단계에서 따로 커밋한다.
- 커밋 메시지는 저장소의 기존 형식을 따른다. `git log --oneline -20` 으로 확인한다.
- 변경이 여러 관심사에 걸치면 커밋을 나눈다.

커밋 후 확인한다. `.issue/` 경로가 하나라도 나오면 잘못 커밋한 것이다.

```bash
git show --name-only --format= HEAD | grep '^\.issue/' && echo "증거가 섞였다 — reset 후 다시"
```

## 5. 왜 묻지 않는가

`issue-start` 는 워크트리 안에서만 동작하고, 그 워크트리는 이 스킬이 방금 이슈 번호로 만든 것이다. 되돌리기도 쉽다(`git reset`, 워크트리 삭제). 매 커밋마다 확인을 받으면 여러 이슈를 동시에 굴리는 흐름이 끊긴다.

반대로 가드가 하나라도 깨졌다는 것은 **여기가 그 워크트리가 아니라는 뜻**이므로, 그때는 예외 없이 확인을 받는다. 이것이 무확인 커밋을 허용하는 유일한 근거다. 확인은 4절의 AskUserQuestion 선택지로 받는다. 평문으로 묻지 않는다.

## 6. 다음

커밋이 끝나면 8.5단계 코드 리뷰(`issue-review` 스킬)를 거친다. 리뷰가 critical / high 지적을 내면 고쳐서 5절대로 다시 커밋한다.
그 뒤에 after 캡처로 넘어간다. `references/evidence-capture.md` 를 따른다.
