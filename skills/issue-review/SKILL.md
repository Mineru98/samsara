---
name: issue-review
description: issue-start 8.5단계와 issue-end 2단계가 호출하는 내부 코드 리뷰 스킬입니다. ocr(open-code-review) delegation 모드로 리뷰 대상 파일과 규칙을 받아, 독립 서브에이전트가 작업 브랜치의 변경을 검토하고 결과를 `.issue/<번호>/evidence/review.json` 에 남깁니다. 사용자가 직접 부르지 않습니다.
user-invocable: false
---

<skill>
  <purpose>
    PR 을 만들기 전에 작업 브랜치의 코드 변경을 한 번 검토한다.
    리뷰할 파일과 규칙은 `ocr` CLI 가 정한다. 검토는 구현 세션과 분리된 새 서브에이전트가 한다.
    결과에는 검토한 커밋을 함께 적어, 리뷰 뒤에 코드가 바뀌었는지 `issue-end` 가 기계적으로 확인할 수 있게 한다.
  </purpose>

  <inputs>
    <arg name="issue" required="true">이슈 번호. 호출한 스킬이 넘긴다</arg>
    <arg name="background" required="false">이슈 요약과 완료 기준. `.issue/<번호>/plan.md` 1절을 쓴다</arg>
  </inputs>

  <preconditions>
    <item>호출자가 `issue-start` 또는 `issue-end` 이고, 현재 디렉터리가 그 이슈의 워크트리</item>
    <item>리뷰할 변경이 커밋되어 있다. 커밋되지 않은 변경은 리뷰 대상이 아니다</item>
    <item>git 2.41+, Node 18+. `ocr` CLI 는 없어도 흐름이 멈추지 않는다 (건너뜀으로 기록)</item>
  </preconditions>

  <hard-rules>
    <rule>구현 세션은 직접 리뷰하지 않는다. `claude`, `codex`, `agy` 모두 공통 실행기를 먼저 호출하고 `fallback` 을 받았을 때만 독립 서브에이전트에 맡긴다.</rule>
    <rule>리뷰어는 코드를 고치지 않는다. findings 만 쓴다. 수정은 호출한 스킬이 한다.</rule>
    <rule>`hold`, 시간 초과, 실행 결과를 알 수 없는 경우에는 독립 리뷰를 추가로 실행하지 않고 보류한다. 에이전트 종료 확인 없이 리뷰를 완료하지 않는다.</rule>
    <rule>`ocr delegate preview` 의 모든 대상은 중복 없이 reviewed 또는 skipped(사유 포함)로 보고해야 한다. `record` 는 경로와 개수를 검증하지만 실제 정독 여부는 증명하지 못한다.</rule>
    <rule>리뷰를 건너뛰기로 확정한 경우에만 `skip` 으로 사유를 기록한다. 보류 상태를 건너뜀이나 완료로 기록하지 않고, 없는 결과를 지어내지 않는다.</rule>
    <rule>`ocr review`(native 모드)는 쓰지 않는다. 별도 API 키가 필요하고 이 스킬의 전제가 아니다.</rule>
    <rule>이슈 코멘트, push, PR 생성을 하지 않는다. 결과 파일을 남기고 호출자에게 돌아간다.</rule>
  </hard-rules>
</skill>

# 스크립트 경로

아래 중 **존재하는 첫 번째 경로**를 `<issue-review>` 로 쓴다.

```text
skills/issue-review              # 플러그인 루트 (Claude Code / Codex)
~/.claude/skills/issue-review    # 홈 설치
~/.codex/skills/issue-review     # 홈 설치
```

# 실행 순서

## 1. 대상 확인

```bash
node <issue-review>/scripts/issue-review.mjs target
```

```text
BASE=main                 기준 브랜치 (.issue/settings.json 기록 → origin/HEAD)
MERGE_BASE=<sha>          작업 브랜치가 갈라진 지점
REVIEW_TARGET=<sha>       `.issue/` 밖을 건드린 마지막 커밋. 증거 커밋은 세지 않는다
OCR=1|0                   ocr CLI 설치 여부
```

기준 브랜치를 판별하지 못하면 exit 2 다. 호출자가 아는 값을 `--base <branch>` 로 넘겨 다시 실행한다.

## 2. ocr 이 없을 때

`OCR=0` 이면 AskUserQuestion 으로 한 번 묻는다.

```text
질문   <호출 스킬의 현재 단계>입니다. 코드 리뷰에 쓰는 ocr CLI 가 설치되어 있지 않습니다. 어떻게 할까요?

1. 설치하고 리뷰 (권장)   npm install -g @alibaba-group/open-code-review 를 실행한 뒤 1절부터 다시 합니다
2. 이번만 건너뛰기        리뷰 없이 진행하고, 건너뛴 사실을 결과와 보고에 남깁니다
```

건너뛰면 사유를 기록하고 6절로 간다.

```bash
node <issue-review>/scripts/issue-review.mjs skip --issue {issue_number} --target <REVIEW_TARGET> --reason "ocr 미설치"
```

## 3. 리뷰 대상 파일

부모는 실행별 비공개 디렉터리를 만들고 그 안에 preview JSON 을 저장한다. `<REVIEW_TARGET>` 은 1절의 전체 SHA 다.

```bash
ocr delegate preview --format json --from origin/<BASE> --to <REVIEW_TARGET> --exclude '.issue/**' > <절대-preview.json>
```

`reviewable_files` 가 0개면 리뷰를 실행하지 않는다. 원래 대상 SHA 를 넘겨 건너뜀을 기록하고 6절로 간다.

```bash
node <issue-review>/scripts/issue-review.mjs skip --issue {issue_number} --target <REVIEW_TARGET> --reason "리뷰 대상 파일 0개"
```

`ocr` 이 `unknown flag: --format` 으로 실패하면 플래그를 빼고 텍스트 출력을 확인한다. 대상이 0개임을 확인하면 위와 같이 건너뛴다. 대상이 있으면 `record --preview` 에 필요한 JSON 을 확보할 수 없으므로 보류하고 보고한다. 그 밖의 오류는 원문을 보고하고 `skip --target <REVIEW_TARGET> --reason "<오류 요약>"` 으로 남긴다.

## 4. 리뷰 실행

부모는 현재 호스트를 `claude`, `codex`, `agy` 중 하나로 지정한다. 기본 호출은 herdr 탭을 만들거나 호스트 인증정보를 읽지 않고 독립 서브에이전트 경로를 반환한다. 이때 환경과 인증은 호출 호스트가 관리한다. Linux에서 운영자가 아래 로컬 게이트웨이를 지정한 경우에만 격리 탭을 대신 선택할 수 있다. 이 경로는 호스트 CLI나 로그인 세션을 사용하지 않는다.

부모는 실행마다 고유한 `runId` 를 정한다. 영문자, 숫자, `_`, `-` 만 사용하고 128자 이내로 만든다. 비공개 실행별 디렉터리에 아직 존재하지 않는 절대 `resultPath` 와 요청 JSON 을 준비한다. 다른 실행의 결과나 기존 파일을 재사용하지 않는다. 실행기는 독립 리뷰 전에 결과 파일을 `0600` 으로 독점 생성한다. 경로가 이미 있으면 `hold/result_exists` 로 거부한다.

부모는 preview 의 모든 대상에 대해 아래 명령으로 OCR 규칙과 커밋된 diff 를 수집한다. 결과와 preview 전체, `BASE`, `MERGE_BASE`, `REVIEW_TARGET`, 이슈 요약과 완료 기준을 공통 `input`에 담는다. 워크트리 경로는 요청의 `workspacePath`에만 둔다. 규칙이나 diff 를 수집하지 못하면 보류한다. 독립 서브에이전트에 `input` 을 전달한다.

```bash
ocr delegate rule --format json --from origin/<BASE> --to <REVIEW_TARGET> <path...>
git --no-pager diff --no-ext-diff --no-textconv --no-color <MERGE_BASE>..<REVIEW_TARGET> -- "<path>"
```

공통 `input` 에는 모든 대상 파일을 검토하고, 규칙 그룹을 체크리스트로 사용하며, 지적의 근거를 실제 코드에서 확인하라는 지시를 포함한다. 근거 없는 지적을 버리고 코드를 수정하지 않는다. 필요한 커밋 파일의 맥락은 부모가 다음 명령으로 수집해 같은 입력에 넣는다.

```bash
git --no-pager show --no-ext-diff --no-textconv --no-color "<REVIEW_TARGET>:<path>"
```

공통 `input` 에 아래 결과의 `coverage` 와 `findings` 형식, 허용하는 severity 와 category 도 포함한다. `coverage.reviewed_paths` 는 검토했다고 보고하는 경로의 배열이다. `skipped_files` 의 각 항목에는 경로와 건너뛴 사유를 적는다. 두 목록은 서로 겹치거나 중복되어서는 안 되며 합집합이 preview 의 `reviewable_files` 전체와 정확히 같아야 한다. `reviewed_files` 는 `reviewed_paths` 의 길이와 같고 `total_files` 는 preview 대상 수와 같아야 한다.

모든 호스트의 실행기 요청 JSON 은 다음 필드를 담는다. `issue` 는 호출자가 넘긴 양의 안전 정수 이슈 번호이며 기록할 때의 `--issue` 와 같아야 한다. 아래 `466` 은 예시이며 실제 번호로 바꾼다. `host` 는 판별한 `claude`, `codex`, `agy` 중 하나다. `input` 은 독립 서브에이전트에 전달할 리뷰 입력이다. `input.targetSha` 와 `input.preview.to` 는 최상위 `targetSha` 와 같은 전체 SHA 여야 한다. `preview` 는 3절에서 저장한 JSON 객체 전체다.

```json
{
  "issue": 466,
  "runId": "review-unique-id",
  "targetSha": "<REVIEW_TARGET 전체 SHA>",
  "host": "claude",
  "workspaceId": "<비어 있지 않은 실행 식별자>",
  "workspacePath": "<워크트리 절대 경로>",
  "resultPath": "<아직 존재하지 않는 결과 파일의 절대 경로>",
  "input": {
    "targetSha": "<REVIEW_TARGET 전체 SHA>",
    "preview": {
      "merge_base": "<MERGE_BASE 전체 SHA>",
      "to": "<REVIEW_TARGET 전체 SHA>",
      "reviewable_count": 3,
      "reviewable_files": [
        { "path": "src/orders.js" },
        { "path": "src/cart.js" },
        { "path": "dist/app.min.js" }
      ]
    },
    "rules": "<대상별 OCR 규칙>",
    "diffs": "<대상별 커밋 diff>",
    "sources": "<필요한 대상 커밋 원본>",
    "context": {
      "base": "<BASE>",
      "issueSummary": "<로컬 경로를 제외한 이슈 요약>",
      "acceptanceCriteria": ["<로컬 경로를 제외한 완료 기준>"]
    },
    "instructions": "<리뷰 지시와 coverage, findings 형식>"
  }
}
```

요청을 절대 경로의 `request.json` 에 저장하고 모든 호스트에서 실행기를 호출한다. 예약이 끝날 때까지 요청 파일을 변경하거나 지우지 않는다. 정상 JSON 응답은 exit 0 이므로 종료 코드가 아니라 응답의 `state` 로 분기한다.

```bash
node <issue-review>/scripts/run-review.mjs <절대-request.json>
```

**격리 탭을 명시적으로 선택할 때** 위 명령 대신 아래 명령을 한 번만 실행한다. `workspaceId`는 현재 `HERDR_WORKSPACE_ID`와 같아야 한다. `HERDR_SOCKET_PATH`는 이 Herdr 서버의 Unix 소켓 절대 경로여야 한다. 소켓·모델·키는 신뢰하는 운영자가 정한다. 리뷰할 저장소, preview, 모델 출력에서 가져오지 않는다.

```bash
node <issue-review>/scripts/run-review.mjs --isolated-tab <절대-request.json> <게이트웨이의-절대-Unix-소켓> <모델> 3<"$REVIEW_KEY_FILE"
```

- 게이트웨이는 현재 사용자 전용 디렉터리의 Unix 소켓에서 `POST /v1/chat/completions`를 받고 `choices[0].message.content`에 JSON 결과를 반환해야 한다. 소켓의 정규 절대 경로를 사용한다. 상위 디렉터리와 소켓은 root 또는 현재 사용자 소유여야 한다. 그룹이나 다른 사용자가 쓰는 상위 디렉터리는 sticky bit가 있어야 한다. FD 3은 현재 사용자만 읽을 수 있는 전용 bearer 파일이다. 키는 RFC 6750 bearer 문자로 된 16~4096자 문자열이어야 한다. 기존 계정의 로그인 파일을 대신 넘기지 않는다. 게이트웨이가 어디로 리뷰 자료를 보내는지 먼저 확인한다.
- 탭의 bwrap 안에는 시스템 Node와 로드에 필요한 라이브러리, 리뷰 클라이언트, 실행별 중개 소켓만 읽기 전용으로 보인다. 호스트 홈·저장소·네트워크·환경은 상속하지 않는다. 키는 부모만 게이트웨이 요청에 붙인다. 탭은 본문 없는 `/review` 요청 한 번만 보낼 수 있고 모델·목적지·헤더·프롬프트를 고를 수 없다. 중개기는 대상 경로·규칙·diff·원본·지시를 보낸다. 공통 `input.context`에서는 `issueSummary` 문자열과 `acceptanceCriteria` 문자열 배열만 보낸다. 두 필드에 로컬 경로를 넣지 않는다. 배경이 없으면 빈 문자열과 빈 배열을 쓴다. 이전 형식인 단일 `context` 문자열은 격리 탭에서 거부한다. 이 경계는 리뷰 클라이언트를 격리한다. 호스트의 herdr, 시작 셸, 운영자가 지정한 게이트웨이는 신뢰 대상이다.
- `completed`이면 `resultPath`가 요청과 같은지 확인하고 반환된 token으로 바로 5절의 `record`를 실행한다. `finish-fallback`을 다시 부르지 않는다. `hold/isolated_tab_unavailable`은 시작 전 전제 실패다. `failed/isolated_tab_failed`는 종료를 확인했지만 채택할 결과가 없다는 뜻이다. `failed/result_reservation_lost`이면 예약 파일이 사라졌거나 바뀌었다. 경로를 재사용하지 않는다. 어느 경우에도 자동으로 독립 리뷰로 바꾸지 않는다.
- `hold/agent_exit_unconfirmed`이면 중개 소켓은 닫히지만 예약과 종료 표식 디렉터리는 남는다. `hold/isolated_tab_cleanup_pending`이면 생성이나 정리를 확인하지 못했다. 반환된 `recheckToken`과 확인된 `tabId`, `paneId`를 비공개로 보관한다. 부모가 응답 전에 종료됐다면 원래 요청의 워크트리에서 비공개 `.issue/review-runner/active/tab-pending.json`의 `recheckToken`을 읽는다. 실행 중인 부모가 아직 예약을 소유하면 재확인은 `hold/launch_in_progress`를 반환한다. 같은 herdr 서버와 워크스페이스에서 다음 명령으로 재확인한다. FD 3이나 모델 호출은 필요 없다.

```bash
node <issue-review>/scripts/run-review.mjs recheck-isolated-tab <절대-request.json> <recheckToken>
```

재확인은 같은 서버에서 소유한 탭만 닫는다. 생성 응답을 잃었으면 고유 라벨로 탭을 찾는다. 명령을 보내기 전이었다면 정리 후 `hold/isolated_tab_unavailable`을 반환한다. 종료 표식이 없거나 신호 종료이면 탭이 사라졌거나 실행이 시작됐다는 증거와 실행 잠금 해제를 함께 확인한다. 종료를 확인하면 늦은 출력을 기록하지 않고 `failed/isolated_tab_failed`를 반환한다. 재확인으로 실행 예약을 해제해도 `resultPath`는 삭제하지 않는다. 다음 요청에는 새 경로를 쓴다. 종료나 소유권이 불명이면 예약을 직접 지우거나 새 리뷰를 띄우지 않는다.

- `state` 가 `fallback` 이면 반환된 `token` 과 기존 `request.json` 을 예약 소유 증표로 비공개 보관한다. 구현 대화를 상속하지 않는 새 독립 서브에이전트 하나에 위와 동일한 `input` 을 전달한다. 별도로 원래 `runId`, `targetSha`, `resultPath` 를 전달한다. 실행기가 `resultPath` 를 빈 파일로 미리 만들고 권한을 `0600` 으로 설정한다. 서브에이전트는 리뷰 후 이 기존 파일에 아래 결과 봉투를 쓴다. 파일을 교체하거나 권한을 바꾸지 않는다. 부모는 서브에이전트의 종료를 확인한 뒤 아래 `finish-fallback` 을 실행한다.
- `state` 가 `failed` 면 리뷰 실행은 끝났고 실행기는 예약을 해제했다. `check` 의 `REVIEW_STATE=failed` 가 뜻하는 차단 지적과 다르다. `reason` 에 따라 사유를 보고한다.
  - `fallback_result_invalid`: 결과가 없거나 잘못됐다. finding 위치 오류라면 `findingNumber` 와 `locationReason` 을 함께 보고한다.
  - `target_mismatch`: 리뷰 대상이 요청과 일치하지 않는다.
  - `git_lookup_failed` 는 finding 위치를 확인하는 Git 조회 실패, `git_timeout` 은 그 조회의 시간 초과다. finding 입력 오류로 보고하지 않는다. 저장소 상태를 점검하고 대상 커밋을 읽을 수 있는지 확인한다.

  `failed` 인 실행은 성공이나 건너뜀으로 기록하지 않는다. 원인을 해결한 뒤 1절부터 새 대상 SHA 와 preview 를 구하고 새 `runId`, `resultPath`, 요청으로 다시 리뷰한다.
- `state` 가 `hold` 이거나 명령 자체의 시간 초과, 명령 오류, 알 수 없는 출력이면 보류하고 이유를 호출자와 사용자에게 보고한다. 독립 리뷰가 진행 중일 수 있으므로 새 리뷰를 띄우지 않는다. 종료가 불명인 실행은 빈 결과 파일과 실행 예약이 남을 수 있고, 이때 레거시 `record` 와 `skip` 도 거부된다. 기동 전 `hold` 는 예약이 해제됐을 수도 있다. 예약 해제 실패는 `hold` 와 `claim_release_failed` 로 반환된다. 예약 파일을 직접 삭제하지 않는다.
- 결과 파일이 없거나 읽을 수 없어도 실행 종료가 불명이라면 보류한다. 결과를 만들어 내지 않는다.

```bash
node <issue-review>/scripts/run-review.mjs finish-fallback <절대-request.json> <token> --agent-exited
```

`finish-fallback` 은 서브에이전트의 종료가 확인된 뒤에만 호출한다. `--agent-exited` 는 종료를 확인했다는 부모의 선언이다. `completed` 를 반환하고 `resultPath` 가 요청과 일치할 때 반환된 `token` 을 비공개 보관하고 5절로 간다. 예약은 아직 유지된다. `failed` 를 반환하면 예약은 이미 해제됐다. 위 `failed` 절차에 따라 `reason` 을 확인한 뒤 새 요청으로 다시 리뷰한다. 잘못된 token 이나 요청 불일치 등으로 예약 소유권을 확인하지 못하면 `hold` 다. 보류 사유를 사용자에게 보고하고 예약 파일을 직접 삭제하거나 새 리뷰를 띄우지 않는다. 명령 오류나 알 수 없는 출력도 보류한다.

아래는 preview 대상이 `src/orders.js`, `src/cart.js`, `dist/app.min.js` 인 경우의 공통 결과 JSON 이다. 독립 서브에이전트가 이 형식을 사용한다.

```json
{
  "runId": "review-unique-id",
  "targetSha": "<REVIEW_TARGET 전체 SHA>",
  "coverage": {
    "total_files": 3,
    "reviewed_files": 2,
    "reviewed_paths": ["src/orders.js", "src/cart.js"],
    "skipped_files": [{ "path": "dist/app.min.js", "reason": "생성 파일" }]
  },
  "findings": [
    {
      "path": "src/orders.js",
      "start_line": 42,
      "end_line": 47,
      "category": "bug",
      "severity": "high",
      "content": "빈 배열일 때 orders[0] 을 읽어 TypeError 가 난다"
    }
  ]
}
```

```text
severity   critical / high / medium / low
category   bug / security / performance / maintainability / test / style / documentation / other
```

finding 의 `path` 와 `start_line`~`end_line` 은 리뷰 대상 커밋(`REVIEW_TARGET`)에 있는 텍스트 파일과 그 줄 범위를 가리킨다. 대상 커밋에서 삭제된 파일은 `merge_base` 의 파일과 줄을 가리킨다. `finish-fallback`과 `--run-id`를 지정한 실행별 `record`는 없는 파일이나 범위를 벗어난 줄을 거부하며, 이때는 기존 `review.json`을 보존한다. `--run-id` 없이 호출하는 레거시 `record`는 이 위치 검증을 하지 않는다.

## 5. 결과 확정

```bash
node <issue-review>/scripts/issue-review.mjs record --issue {issue_number} \
  --target <REVIEW_TARGET> --input <절대-resultPath> \
  --run-id <runId> --preview <절대-preview.json> --token <completed에서 반환한 token>
```

부모가 실행한 `record` 는 실행 ID, 대상 SHA, preview, 결과 파일과 token 으로 예약 소유권을 검증한다. 대상 파일을 전부 건너뛰면 `status: incomplete` 로 기록하며 통과로 처리하지 않는다. 경로 목록은 리뷰어의 보고다. 목록 일치는 파일을 실제로 읽거나 충분히 정독했다는 기계적 증명이 아니다. `--target` 에는 1절에서 받은 `REVIEW_TARGET` 을 그대로 넘긴다. 기록이 성공하면 실행기가 소유한 예약을 해제한다. 실패 시 결과를 완료나 건너뜀으로 처리하지 않는다. 오류를 해결해 같은 소유권으로 재시도하거나 아래 절차에 따라 결과를 포기한다. 리뷰하는 사이에 코드 커밋이 끼어 exit 4 로 거부되면 결과를 포기하고 1절부터 다시 한다. 기록이나 예약 해제 결과가 불명확하면 새 리뷰를 띄우지 않고 보류한다.

`record --run-id` 가 finding 검증에 실패하면 stdout에 `REVIEW_RECORD_ERROR=<사유>`를, stderr에 첫 실패 finding의 번호와 설명을 출력한다. 기존 `review.json`과 실행 예약은 그대로 둔다.

- exit 3: `git_lookup_failed`는 파일을 조회하지 못한 경우이고 `git_timeout`은 조회 시간이 초과된 경우다. finding을 수정하지 말고 Git 상태를 확인한 뒤 같은 결과와 token으로 재시도한다.
- exit 2: `missing_file`, `line_out_of_range` 등은 finding 입력 오류다. 해당 finding을 확인한다. 인자나 결과 봉투 오류도 exit 2이지만 이 경우에는 `REVIEW_RECORD_ERROR`를 출력하지 않는다.

종료가 확인되어 `completed` 를 받은 결과를 기록하지 않고 포기할 때만 원래 요청과 `completed` 의 token 으로 예약을 해제한다.

```bash
node <issue-review>/scripts/run-review.mjs discard-completed <절대-request.json> <token>
```

`state` 가 `discarded` 인지 확인한다. `hold`, 명령 오류 또는 알 수 없는 출력이면 보류하고 예약 파일을 직접 삭제하지 않는다. 종료가 불명인 실행에는 이 명령을 쓰지 않는다. 기존 레거시 `record` 호출은 `--run-id` 없이 계속 지원되지만, 새 실행기 결과에 레거시 경로를 사용해 소유권 검증을 우회하지 않는다.

`record` 가 성공하면 부모가 아래 `check` 를 실행한다. `check` 성공과 `REVIEW_STATE` 를 확인한 뒤에만 리뷰 결과를 판정한다. `REVIEW_STATE=incomplete` 면 `BLOCKING=0` 이어도 통과가 아니며 6절의 성공 경로로 가지 않는다.

```bash
node <issue-review>/scripts/issue-review.mjs check --issue {issue_number}
```

`.issue/{issue_number}/evidence/review.json` 이 생긴다. 증거 폴더에 있으므로 증거 커밋·미러에 함께 실린다. 출력의 `BLOCKING=` 이 critical + high 개수다. 검증이 실패하면 완료로 처리하지 않고 오류를 보고한다. 누락되거나 잘못된 결과를 고치려고 독립 리뷰를 중복 실행하지 않는다.

## 6. 호출자에게 돌려주기

```text
BLOCKING=0   medium / low 지적을 요약해 돌려준다. 호출자는 리포트의 `## 남은 이슈` 에 옮긴다
BLOCKING>0   지적 목록을 돌려준다. 호출자가 고쳐 커밋한 뒤 이 스킬을 1절부터 한 번 더 부른다
```

두 번째 리뷰에서도 `BLOCKING>0` 이면 더 반복하지 않는다. 호출자가 AskUserQuestion 으로 묻는다.

```text
질문   <호출 스킬의 현재 단계>입니다. 수정 뒤에도 리뷰에서 심각도 높은 지적이 <n>건 남았습니다. 어떻게 할까요?

1. 지적을 보고 직접 정하기 (권장)   지적별로 고칠지 넘어갈지 알려 주세요
2. 남긴 채 진행                     리포트의 남은 이슈에 그대로 적고 다음 단계로 갑니다
3. 여기서 중단                      워크트리와 커밋은 그대로 둡니다
```

# 최신 여부 확인

`issue-end` 는 PR 전에 이 명령으로 리뷰가 현재 코드에 대한 것인지 본다.

```bash
node <issue-review>/scripts/issue-review.mjs check --issue {issue_number}
```

```text
exit 0   최신. STATUS=reviewed 또는 skipped (건너뛴 기록도 통과한다. SKIP_REASON 을 보고에 옮긴다)
         REVIEW_STATE=reviewed · failed(critical·high 가 남음) · skipped-with-reason 으로 셋을 구분해 보고한다
         HEAD_SHA 가 REVIEWED_SHA 와 달라도 정상이다. CHANGES= 가 그 사이 커밋 종류, INVALIDATES= 가 다시 볼 검증이다
         증거 커밋(evidence)·코드 충돌 없는 base merge(base)는 리뷰를 무효화하지 않는다
exit 3   review.json 이 없다(REVIEW_STATE=missing)·읽지 못한다(unknown)·검토한 파일이 없다(incomplete)  → 1절부터 실행
exit 4   리뷰 뒤에 코드가 바뀌었다(REVIEW_STATE=stale)    → 1절부터 다시 실행 (커밋되지 않은 코드 변경, 충돌을 손으로 해소한 merge 커밋도 exit 4. 먼저 커밋한다)
         HISTORY=appended   리뷰한 커밋 뒤에 커밋이 붙었다
         HISTORY=rewritten  rebase·amend 등으로 리뷰한 커밋이 조상이 아니다. REVALIDATE= 의 상태(review, evidence,
                            pr-head, merge-approval, ci)를 모두 다시 확인한다
```
