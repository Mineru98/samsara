# 보고 형식 · 링크와 경로 · 전체 흐름

`SKILL.md` 의 `# 현재 단계 밝히기`, `# 문제 보고 형식`, `# 링크와 경로 쓰는 법`, `## 마무리 보고` 에서 옮긴 원문이다(issue #… 분할). 승인·게시 조건은 여기에 없고 SKILL.md 본문에 있다.

## 현재 단계 — 위치·질문·전체 흐름

## 위치는 분량으로 정한다

```text
5줄 미만   단계를 먼저 말하고, 이어서 할 말을 한다
5줄 이상   할 말을 먼저 하고, 마지막에 `현재 단계 — <표기>` 를 한 줄로 남긴다
```

줄 수는 사용자에게 보이는 본문 기준이며 AskUserQuestion 선택지는 세지 않는다.

### 5줄 미만 — 앞에 붙인다

```text
issue-start 5단계(워크트리 생성)입니다. 워크트리를 어디에 만들지 한 번만 정하겠습니다.
```

### 5줄 이상 — 뒤에 붙인다

```text
계획을 `.issue/11/plan.md` 에 저장했습니다.

원인 가설과 검증 방법을 정리했습니다.
증거 캡처 조건도 함께 확인했습니다.
다음에는 워크트리를 만들겠습니다.

현재 단계 — issue-start 4단계(코드베이스 대조 분석)
```

## 질문일 때

질문 본문에 단계 표기를 넣고, 선택지에는 반복하지 않는다.

```mermaid
flowchart TD
    A[/"/issue-start {인자}"/] --> B{인자가 이슈 번호?}
    B -- 아니오 --> B1[plan 모드 전환]
    B1 --> B2[AskUserQuestion: 이슈로 등록할까요?]
    B2 -- 등록 --> B3[issue-create 설치 확인·자동 설치] --> B4["/issue-create 위임"] --> C
    B2 -- 취소 --> Z0[중단]
    B -- 예 --> C{git repo + gh auth}
    C -- 실패 --> Z0
    C -- 통과 --> D[fetch: 본문·코멘트·라벨·이미지 수집]

    D --> E[issue.md 정독 + 이미지 Read 로 열람]
    E --> F{작업 성격 판정}
    F -->|UI| G1[frontend-analysis.md]
    F -->|서버| G2[backend-analysis.md]
    F -->|둘 다| G3[두 레퍼런스 모두]

    G1 --> H[코드베이스 대조 분석]
    G2 --> H
    G3 --> H
    H --> I[plan.md 저장]

    I --> J{worktree.layout 설정됨?}
    J -- 아니오 --> J1[AskUserQuestion: sibling / children] --> J2[settings.json 에 고정] --> K
    J -- 예 --> K[워크트리 생성]

    K --> L[before 캡처 · 파일 수정 전]
    L --> M[구현]
    M --> N{guard 통과?}
    N -- 아니오 --> N1[사용자 확인 후 커밋]
    N -- 예 --> N3{commit-check 승인 필요?}
    N3 -- 예 --> N1
    N3 -- 아니오 --> N2[묻지 않고 커밋]
    N1 --> V
    N2 --> V[issue-review: 서브에이전트 코드 리뷰]
    V -- critical·high 지적 --> V1[수정 후 다시 커밋 · 리뷰 1회 더] --> V
    V -- 통과 또는 건너뜀 --> O[after 캡처 · 바운딩 박스 포함]

    O --> P[증거 커밋 + 브랜치 push]
    P --> Q0{evidence-mirror --push: 미러 커밋 secret 검사}
    Q0 -- 검출 · 검사 실패 · 이미지 아닌 미검사 파일 --> Q1[push 안 함 · exit 3 SUSPECTED_SECRET/UNSCANNED_FILE · 증거에서 지우고 다시] --> Q0
    Q0 -- 통과 --> Q[기본 브랜치에 증거 커밋 push]
    Q --> R{비공개 저장소?}
    R -- 아니오 --> R1[evidence-urls: 미러 기준 raw URL]
    R -- 예 --> R3[evidence-urls: gh-attach 자동 업로드 시도]
    R3 --> R4{전부 성공?}
    R4 -- 예 --> S[report-check + gh issue comment]
    R4 -- 아니오 --> R2[실패한 이미지만 이슈 웹 UI 업로드: user-attachments URL]
    R1 --> S
    R2 --> S
    S --> S0{이미지 렌더링 확인}
    S0 -- 깨짐 --> R
    S0 -- 정상 --> S1[sync-base: 메인 체크아웃 최신화]
    S1 -- 막힘 --> S2[AskUserQuestion: 어떻게 받아올지] --> T
    S1 -- 성공 --> T[보고 + 다음 행동 4지선다]
```



## 문제 보고 형식

무언가 막히거나 어긋났을 때는 아래 다섯 줄 순서를 그대로 지킨다. 순서를 바꾸거나 건너뛰지 않는다.

```text
1. 상황      지금 어디까지 왔고 무엇을 하려던 중인지
2. 문제      무엇이 잘못됐는지
3. 멀쩡한 것  무엇은 문제가 없는지 (사용자가 피해 범위를 알아야 한다)
4. 원인      왜 그렇게 됐는지 (아는 만큼만. 모르면 모른다고 쓴다)
5. 선택      사용자가 정해야 할 것 — AskUserQuestion 으로 고를 수 있게
```

**쉬운 말로 쓴다.** 전문 용어는 꼭 필요할 때만 쓰고, 쓸 때는 바로 옆에 풀어 준다.

```text
나쁜 예   detached HEAD 상태에서 rebase 충돌로 인해 워크트리가 dirty 합니다.
좋은 예   지금 워크트리(이슈 하나를 위해 따로 만든 작업 폴더)에 저장 안 된 변경이 남아 있습니다.
```

**"문제 없는 것"을 반드시 적는다.** 사용자는 어디까지 망가졌는지를 가장 먼저 알고 싶어 한다.

```text
문제      증거 이미지를 기본 브랜치에 올리지 못했습니다.
멀쩡한 것  코드 변경과 커밋은 그대로 남아 있습니다. 이슈도 그대로입니다.
```

**마지막은 항상 질문이다.** 사용자가 무엇을 정해야 하는지 모른 채 끝내지 않는다.
선택지는 2~4개, 권장안을 첫 번째에 두고 각 선택의 결과를 한 줄로 적는다.

### 예시

```text
상황      이슈 #59 의 코드 변경과 커밋까지 끝냈고, 증거를 기본 브랜치에 올리는 중이었습니다.
문제      기본 브랜치가 보호되어 있어 올리지 못했습니다.
멀쩡한 것  코드 변경, 커밋, 작업 브랜치 push 는 모두 끝났습니다. 잃은 것은 없습니다.
원인      저장소 설정에서 main 브랜치에 직접 push 를 막아 둔 것으로 보입니다.

질문: issue-start <n>단계(<단계 이름>)입니다. 증거를 어디에 올릴까요?
- 별도 브랜치에 올리기 (권장)   evidence/issue-59 브랜치를 만들어 올립니다. 이슈의 이미지는 정상 표시됩니다.
- 이미지를 직접 첨부           이슈 웹 페이지에 이미지를 끌어다 놓습니다. 손이 한 번 더 갑니다.
- 증거 없이 진행               이미지 없이 글로만 남깁니다. 나중에 확인이 어려워집니다.
```



## 링크와 경로 쓰는 법

보고·질문·마무리 요약에서 이슈·PR·워크트리를 가리킬 때 아래를 지킨다. 네 스킬(issue-create / issue-start / issue-end / issue-merge)이 같은 규칙을 쓴다.

## 이슈 · PR · 코멘트는 항상 클릭되게

맨 URL 을 그대로 붙이거나 번호만 적지 않는다. `[설명](링크)` 형식으로 쓴다.

```text
나쁜 예   이슈    #59 탭 활성 상태 초기화
          코멘트  https://github.com/owner/repo/issues/59#issuecomment-123

좋은 예   이슈    [#59 탭 활성 상태 초기화](https://github.com/owner/repo/issues/59)
          PR      [#103 fix(tab): 활성 상태 유지](https://github.com/owner/repo/pull/103)
          코멘트  [리포트 보기](https://github.com/owner/repo/issues/59#issuecomment-123)
```

주소는 이미 손에 들어온다. 직접 조립하지 않는다.

```text
gh issue view <n> --json url          이슈 주소
gh pr view <n> --json url             PR 주소
gh issue comment ... 의 출력           방금 단 코멘트 주소
issue-end   context   출력의 issueUrl / openPr.url
issue-merge inventory 출력의 issueUrl / pr.url
```

저장소를 식별하지 못해 주소를 만들 수 없으면 **번호만 적고** 그 사실을 한 줄 남긴다. 없는 링크를 지어내지 않는다.

## 워크트리 경로는 배치에 맞는 형태로

`ctrl+클릭` 으로 열리려면 형태가 배치와 맞아야 한다.

```text
children   저장소 안  → 상대 경로   .issue/worktrees/59-tab-active-state
sibling    저장소 밖  → 절대 경로   /Users/me/work/repo-issue-59
```

sibling 을 상대 경로로 적으면 `../repo-issue-59` 가 되어 **없는 경로로 열린다.** 반대로 children 을 절대 경로로 적으면 쓸데없이 길다.

스크립트가 계산해 둔 값을 그대로 쓴다.

```text
issue-start.mjs worktree   출력의 WORKTREE_DISPLAY=
issue-end.mjs   context    출력의 worktrees[].display
issue-merge.mjs inventory  출력의 worktrees[].display / excluded[].display
```

직접 판단해야 하면 설정이 아니라 **실제 경로**를 본다. `git worktree list` 로 경로를 얻어 저장소 루트 아래면 children, 아니면 sibling 이다. 설정값은 새로 만들 때만 쓰이므로, 이미 있는 워크트리는 예전 설정으로 만들어졌을 수 있다.



## 마무리 보고

| 항목 | 내용 |
| --- | --- |
| **이슈** | [#{issue_number} \<제목\>](\<이슈 URL\>) |
| **핵심 발견** | \<3줄 이내, 줄바꿈은 `<br>` 사용\> |
| **계획** | `.issue/{issue_number}/plan.md` |
| **워크트리** | \<WORKTREE_DISPLAY 값\> (\<layout\>) |
| **상태** | `status:in-process` |
| **브랜치** | \<이름\> |
| **기본 브랜치** | \<base\> (\<판별 출처\>) |
| **커밋** | \<구현 커밋\> + \<증거 커밋\> |
| **리뷰** | \<reviewed: critical n / high n / medium n / low n\> 또는 \<skipped: 사유\> |
| **증거** | before \<n\>장 / after \<n\>장 (박스 \<n\>개) |
| **코멘트** | [리포트 보기](\<이슈 코멘트 URL\>) |
| **동기화** | \<메인 최신화 결과 또는 건너뛴 사유\> |
| **다음** | \<사용자가 고른 행동\> |

> 현재 단계 — issue-start 13단계(다음 행동 선택) 완료

값이 없는 항목은 행을 지우지 말고 `-` 로 채운다.
