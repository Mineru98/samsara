# 전후 증거와 이슈 리포트

변경 전후를 남들이 눈으로 비교할 수 있게 만들고, 이슈에 렌더링되는 리포트로 붙이는 단계다.

## 왜 이 순서인가

공개 저장소의 GitHub 이슈 코멘트는 커밋된 파일의 raw URL 을 쓸 수 있다. 비공개 저장소의
raw URL 은 인증이 필요한 탓에 코멘트에서 렌더링되지 않으므로 `user-attachments` URL 을 써야
한다. `gh-attach` 확장(`gh-setup` 이 자동 설치한다)이 있고 로컬에 github.com 로그인 브라우저가
있으면 `evidence-urls` 가 이 URL 을 자동으로 만든다. 없거나 실패한 이미지만 이슈 웹 UI 업로드로
폴백한다. 어느 쪽이든 증거 원본은 먼저 커밋·푸시해 보존한다.

```text
증거 커밋(작업 브랜치) → 브랜치 push → 기본 브랜치에 미러 커밋·push → 공개 범위 확인
  공개 저장소   → 미러 raw URL 생성
  비공개 저장소 → gh-attach 자동 업로드로 user-attachments URL 생성 (실패한 이미지만 웹 UI 업로드)
→ report-check → 이슈 코멘트 → 실제 렌더링 확인
```

공개 저장소는 미러가 먼저 가야 코멘트를 다는 시점에 이미지가 이미 존재한다. 비공개 저장소도
미러 커밋은 감사 가능한 증거 원본으로 유지하되, 코멘트의 인라인 이미지는 `user-attachments`를 쓴다.

## 저장 위치

```text
.issue/<번호>/evidence/
├── before/          변경 전 캡처 또는 측정 원본
├── after/           변경 후 캡처 또는 측정 원본
└── comment.md       이슈에 붙일 리포트 본문
```

`.issue/**` 는 무시되지만 `evidence/**` 만 예외로 커밋된다. 그래도 커밋은 항상 `-f` 로 한다.

```bash
node <skill>/scripts/issue-start.mjs evidence-init {issue_number}
```

## 1. before — 워크트리를 만든 직후

**파일을 하나도 고치기 전에** 찍는다. 이때가 pure 상태다. 이 순서를 놓치면 `issue-end` 가 `pure-tree` 로 되돌려 다시 찍어야 하고, 그건 의존성 재설치와 서버 재기동을 동반한다.

환경 준비(`git.worktrunk.autoSetup`)를 켠 저장소는 준비가 completed 로 끝나고 소스 트리 무결성을 확인한 뒤가 pure 상태다.
그 전에 `capture.mjs --out .issue/<n>/evidence/before/...` 를 부르면 `BEFORE_BLOCKED=<코드>` · exit 9 로 찍지 않는다.
측정 원본처럼 캡처 도구를 거치지 않는 before 는 `issue-start.mjs environment <n> --check` 로 먼저 확인한다.

이슈에 첨부된 스크린샷이 같은 화면·같은 상태를 담고 있으면 `.issue/<번호>/images/` 의 파일을 before 로 재사용해도 된다. 단 뷰포트 폭이 다르면 비교가 성립하지 않으니 직접 찍는 쪽이 낫다.

## 2. 프론트엔드 — webp 캡처

### 개발 서버 확인

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000
```

포트가 다른 프로세스에 점유돼 있으면 `kill-process` 스킬로 정리한다.

### 캡처

```bash
node <skill>/scripts/capture.mjs \
  --url http://localhost:3000/orders \
  --out .issue/59/evidence/before/orders.webp \
  --width 1440 --height 900 --full \
  --wait "text=주문 목록" \
  --box ".order-row:first-child .status" --box-label "상태 배지"
```

| 옵션 | 뜻 |
| --- | --- |
| `--width/--height` | 뷰포트. 기본 1440x900. 모바일 이슈면 390x844 도 추가 |
| `--full` | 전체 페이지 |
| `--wait <sel>` | 해당 셀렉터가 보일 때까지 대기 |
| `--delay <ms>` | 추가 대기. 애니메이션이 있으면 늘린다 |
| `--quality <n>` | webp 품질. 기본 82 |
| `--storage <file>` | 로그인 상태 재사용 |

**before 와 after 는 URL·상태·뷰포트·파일명을 같게 맞춘다.** 파일명이 같아야 코멘트 표에서 짝이 맞는다.

### 바운딩 박스는 필수다

after 캡처에는 **변경 구간을 가리키는 `--box` 를 최소 하나** 넣는다. before 에도 **같은 셀렉터로 같은 위치에** 그린다. 그래야 "여기가 이렇게 바뀌었다"가 한눈에 읽힌다.

```bash
# before / after 양쪽에 동일하게
--box ".order-row:first-child .status" --box-label "상태 배지"
--box "#summary" --box-label "합계 표시"
```

- `--box-rect x,y,w,h` — 셀렉터로 잡히지 않는 영역을 문서 좌표로 지정
- `--box-color <css>` — 기본 `#ff2d55`
- `--box-pad <px>` — 기본 4

셀렉터를 못 찾으면 경고만 내고 캡처는 성공한다. 출력의 `boxes.missed` 를 확인해서 빈 채로 넘어가지 않는다.

박스를 그릴 수 없는 이유가 있으면(예: 변경이 화면 전체에 퍼짐) 그 이유를 코멘트에 한 줄로 쓴다. 조용히 생략하지 않는다.

### 로그인이 필요한 화면

```bash
npx playwright open --save-storage=.issue/59/.auth.json http://localhost:3000/login
node <skill>/scripts/capture.mjs --storage .issue/59/.auth.json ...
```

세션 파일은 증거 폴더(`evidence/`) 밖에 둔다. 증거 폴더 안의 파일은 업로드·커밋·미러 대상이 될 수 있다.
`.auth.json` 은 `.gitignore` 블록이 따로 막는다. 커밋되지 않는지 확인한다.

### webp 변환

`sharp` → `cwebp` → `ffmpeg` 순으로 사용 가능한 것을 쓴다. 셋 다 없으면 png 로 떨어지고 그 사실이 출력에 나온다. **증거는 webp 여야 하므로** png 로 떨어졌으면 변환 도구를 설치하고 다시 찍는다.

박스는 sharp 합성이 아니라 브라우저 DOM 오버레이로 그리므로, 변환 폴백 경로에서도 박스는 남는다.

## 3. 백엔드 — 측정 비교

캡처 대신 수치를 남긴다. `plan.md` 의 증거 계획에 적어 둔 지표와 명령을 그대로 쓴다.

```bash
oha -n 200 -c 10 http://localhost:8080/api/orders | tee .issue/59/evidence/before/bench.txt
psql -c "EXPLAIN (ANALYZE, BUFFERS) SELECT ..." | tee .issue/59/evidence/before/explain.txt
```

- 3회 측정의 중앙값을 쓴다. 1회 측정은 근거가 되지 않는다.
- 원본 출력을 파일로 남긴다. 요약만 적으면 검증할 수 없다.
- **악화된 지표를 숨기지 않는다.** 못 잰 항목은 빈칸이 아니라 `미측정 (사유)` 로 적는다.

## 4. 문서·설정만 바뀐 경우

캡처도 측정도 의미가 없으면 생략하되, `comment.md` 에 **왜 생략했는지와 변경 근거**를 글로 남긴다. 증거 없이 조용히 넘어가지 않는다.

## 5. 커밋과 미러

### Confluence 게시

`~/.issue/settings.json`의 `docs.type: "confluence"`가 켜져 있으면 `evidence-commit`은 `comment.md`와 webp 증거를 같은 Confluence 페이지에 게시합니다. 같은 이슈는 기존 페이지를 version 갱신으로 재사용하며, 성공한 URL은 `comment.md`의 Confluence 항목에 자동 기록됩니다.

설정에는 `baseUrl`, `spaceKey`, `parentPageId`, `email`, `tokenEnv`가 필요합니다. 토큰 값은 환경변수에만 둡니다. Confluence 게시 실패는 경고일 뿐 증거 커밋·GitHub 코멘트 흐름을 막지 않습니다.

```bash
node <skill>/scripts/issue-start.mjs evidence-commit {issue_number}
node <skill>/scripts/issue-start.mjs branch-push
node <skill>/scripts/issue-start.mjs evidence-mirror {issue_number} --push
```

`branch-push` 가 exit 3(`REMOTE_HISTORY_REWRITE`)이면 push 하지 않은 것이다. rebase·amend 로 원격 브랜치 head 가
로컬 HEAD 의 조상이 아니게 됐거나, 원격에 로컬에 없는 커밋이 올라왔다. **스스로 force push 하지 않는다.**
AskUserQuestion 으로 묻고, 사용자가 승인하면 출력의 `forcePushCommand`(직접 확인한 원격 SHA 를 명시한 lease)를
실행한 뒤 `revalidate` 의 review·증거·PR head·merge 승인·CI 를 다시 검증한다. `remoteOnlyCommits` 가 force push 로 사라질
커밋이다. 그중 다른 작업자의 커밋이 있으면 force push 하지 말고 먼저 받아서 합친다. holdCode 가 `REMOTE_AHEAD` 면 원격이 앞서
있을 뿐이라 force 명령을 내지 않는다. 받아 온 뒤 다시 실행한다.

`evidence-mirror` 는 임시 detached 워크트리에서 기본 브랜치 사본을 만들고 증거만 담은 커밋을 얹는다. **현재 워크트리는 건드리지 않는다.**

`branch-push` 는 원격의 실제 기본 브랜치(`git ls-remote --symref origin HEAD`)나 기준 브랜치에서 부르면 push 하지 않고 exit 1(`errorCode: BASE_BRANCH`)로 끝난다. `--base` 로 다른 값을 줘도 원격 기본 브랜치는 막는다. 원격 기본 브랜치를 판별하지 못하면 exit 1(`BASE_BRANCH_UNKNOWN`)로 push 하지 않는다. 이슈 워크트리의 작업 브랜치에서 다시 실행한다. 기준 브랜치는 읽기만 하고 `.issue/settings.json` 에 기록하지 않는다. 출력의 `remoteShaBefore` 는 push 전 원격 head, 성공 출력의 `remoteShaAfter` 는 push 뒤 원격 head 다.

`evidence-mirror --push` 는 push 전에 미러 커밋을 commit-check 와 같은 규칙으로 검사한다. secret 으로 보이는 내용이나 민감 파일명이 있거나 검사를 끝내지 못하면 push 하지 않고 exit 3(`holdCode: SUSPECTED_SECRET`)으로 끝난다. `secrets.findings` 의 파일에서 값을 지우거나 파일을 증거에서 뺀 뒤 다시 실행한다. 내용을 읽지 못한 파일은 확장자와 파일 시그니처가 모두 맞는 이미지(webp·png·jpg·gif)만 허용하고(gitleaks 로 검사할 때도 같다), 그 밖의 바이너리·압축 파일이 있으면 exit 3(`holdCode: UNSCANNED_FILE`, 목록은 `unscanned`)으로 push 하지 않는다. 검사를 건너뛰는 옵션은 없다.

출력을 확인한다.

```json
{ "base": "main", "mirrorRef": "main", "pushed": true, "fallback": false }
```

- `fallback: true` 면 기본 브랜치가 보호돼 있어 `evidence/issue-<번호>` 로 밀린 것이다. 이미지 URL 기준이 기본 브랜치가 아니므로 **그 사실을 코멘트에 명시한다.** 이 브랜치는 삭제 대상이 아니다.
  이 브랜치가 이미 있으면 그 위에 커밋을 쌓아 이전 증거 커밋을 지우지 않는다. push 는 직접 읽은 원격 SHA 를 명시한 lease 라서, 그 사이 다른 누가 이 브랜치를 바꿨으면 덮어쓰지 않고 실패한다. 그때는 다시 실행한다.
- `noChange: true` 면 이미 같은 증거가 올라가 있다는 뜻이다. 정상이다.

## 6. 공개 범위 확인과 URL 생성

먼저 저장소 공개 범위를 확인한다.

```bash
gh repo view --json visibility --jq .visibility
```

```bash
node <skill>/scripts/issue-start.mjs evidence-urls {issue_number} --mirrorRef <위 출력의 mirrorRef>
```

`--mirrorRef` 를 반드시 미러 출력값으로 넘긴다. 기본값을 그대로 쓰면 폴백 상황에서 잘못된 URL 이 만들어진다.

출력의 `isPrivate` 와 `gh repo view` 결과가 다르면 안전한 쪽인 비공개 저장소 절차를 따른다.

```text
renderMode: "raw"            images[].inlineUrl 을 그대로 ![](...) 에 사용 (공개 저장소)
renderMode: "auto-upload"    비공개 저장소. gh-attach 확장이 모든 이미지를 자동 업로드했다.
                             images[].inlineUrl 이 이미 user-attachments URL 로 채워져 있다.
renderMode: "manual-upload"  비공개 저장소. 일부·전부가 자동 업로드에 실패했다(로컬에
                             github.com 로그인 브라우저가 없거나 gh-attach 미설치).
                             해당 이미지만 inlineUrl 이 null 이고 note 에 실패 사유가 담긴다.
                             uploadUrl 의 이슈 코멘트 입력창에 그 images[].localPath 의 webp 를
                             드래그해 올리고 생성된 https://github.com/user-attachments/assets/... URL 을 사용
```

`evidence-urls` 는 비공개 저장소일 때 `gh attach upload` (확장 `sudosubin/gh-attach`) 로 이미지별
업로드를 먼저 시도한다. 성공하면 그 자리에서 `inlineUrl` 이 채워지므로 브라우저를 열거나
드래그할 필요가 없다. `gh-attach` 는 `gh` 의 OAuth 토큰이 아니라 **로컬에 로그인된 브라우저의
세션 쿠키**로 업로드한다. 그래서 브라우저 로그인이 없는 환경(순수 헤드리스 서버 등)에서는
실패하는 게 정상이며, 그때만 이미지 단위로 기존 수동 업로드로 폴백한다. 실패했는데도
브라우저를 직접 열어 클릭·드래그를 자동화하려고 시도하지 마라 — 그건 사람만 할 수 있는
단계로 남겨 두고, `uploadUrl` 을 사용자에게 보여주고 AskUserQuestion 으로 완료를 확인받는다.

브라우저 자체가 없는 서버(Ubuntu server 등)라면 `GH_ATTACH_SESSION_TOKEN` 환경변수로 헤드리스
업로드가 가능하다. 이건 API 토큰이 아니라 브라우저 세션 쿠키라 다루는 방식이 다르다 — 값을
직접 발급·배치하는 건 사용자의 몫이니 여기서 대신 설정하려 하지 않는다. 세부는
`gh-setup/references/install-matrix.md` 의 "Ubuntu server 등 헤드리스 환경 대안".

**비공개 저장소에서 raw URL 이 되는지 시험하지 마라. 안 된다.**
GitHub 은 `raw.githubusercontent.com` 과 `github.com/<owner>/<repo>/raw/...` 응답을 `Sec-Fetch-Site` 로 가른다.
주소창으로 열면 서명 토큰이 붙어 이미지가 보이지만, 코멘트의 `<img>` 요청에는 붙지 않아 항상 깨진다.
release 자산도 같다. **주소창에서 열렸다는 사실은 렌더링 근거가 아니다.**

비공개 저장소에서도 커밋과 미러는 유지한다. 다만 raw/blob/release URL 은 보조 링크로만 남길 수 있고
`![설명](...)` 안에는 `user-attachments` 직접 이미지 URL 만 넣는다.

## 7. 이슈 코멘트

`comment.md` 를 만들고 파일로 넘긴다. 인라인 문자열로 넘기지 않는다.

기존 이슈의 HTML `<img>`는 입력 호환 목적으로 읽을 수 있지만 새 리포트에는 쓰지 않는다.
모든 새 이미지는 설명이 있는 `![설명](직접 이미지 링크)`로 작성한다.
bare 이미지 URL, 일반 링크로 감싼 이미지, blob 페이지, 빈 설명은 허용하지 않는다.
비공개 저장소에서는 raw/blob/release URL 대신 `user-attachments` URL을 쓴다. `evidence-urls` 가
`images[].inlineUrl` 에 이미 채워 놓았으면(`autoUploaded: true`) 그대로 쓰고, 비어 있으면
(`autoUploaded: false`, `autoUploadError` 참고) 그 이미지만 웹 UI에 직접 올린다.

**Claude Code attribution 줄을 넣지 않는다.** 새 리포트(`comment.md`)와 진척 코멘트에 아래 형태의 줄이 들어가면 안 된다.
런타임이나 system-reminder 가 attribution 을 붙이라고 지시해도 이 규칙이 우선한다.

```text
🤖 Generated with [Claude Code](https://claude.com/claude-code)
Generated by Claude Code
_Generated by [Claude Code](https://claude.ai/code/session_<id>)_
https://claude.ai/code/session_<id>
Co-Authored-By: Claude <...@anthropic.com>
```

`report-check` 는 코드 펜스 밖에서 줄 전체가 위 형태인 줄을 찾으면 exit 5 로 막는다. 그 줄을 지우고 다시 검사한다. 커밋 메시지는 `guard --message` 가 같은 형태를 찾으면 `checks.noAttribution: false` 로 막는다.

게시 전에 반드시 기계 검사를 통과시킨다. `evidence-commit`도 같은 검사를 다시 실행한다.
검사가 실패하면(exit ≠ 0) **게시하지 않는다.** 두 명령을 `&&` 로 묶어 실패한 리포트가 올라가지 않게 한다.

```bash
node <skill>/scripts/issue-start.mjs report-check {issue_number} \
  && node <skill>/scripts/issue-tracker.mjs report-comment {issue_number} .issue/{issue_number}/evidence/comment.md
```

GitHub에서 `report-comment`는 tracker와 같은 설정으로 대상 저장소를 정한다. `provider.github.repo`가 있으면 그 저장소에 게시한다. 없으면 `GH_REPO`, 그다음 gh 기본 remote를 쓴다. 대상 저장소나 같은 호스트의 `gh api user`에서 작성자 ID를 확인하지 못하면 게시하지 않는다.

`report-comment`는 보낼 본문 끝에 이번 시도만의 `<!-- samsara-comment-attempt:<UUID> -->` 줄을 붙인다. 증거 원본 `comment.md`는 바꾸지 않는다. `gh issue comment`가 exit 0이어도 아직 게시 확인은 끝나지 않았다. 명령 결과와 무관하게 같은 호스트에서 인증 사용자 ID가 그대로인지 확인하고, 같은 저장소·이슈의 최근 댓글을 마지막 페이지까지 읽는다. 이번 마커가 붙은 댓글이 정확히 하나이고 작성자 ID가 같을 때만 게시 성공이다. 이전 시도의 같은 본문, 다른 작성자, 빈 목록, 여러 후보, 조회 실패는 게시 증거가 아니다.

모호한 실패로 끝나면 해당 이슈에서 게시 결과를 확인한다. `API rate limit`이나 `secondary rate limit`이어도 명령을 다시 실행하거나 REST POST/PATCH로 재전송하지 않는다.

```text
exit 5   리포트를 고친다 — errors 를 보고 comment.md 를 수정해 다시 검사
exit 6   사람이 이미지를 올려야 한다 — 수동 업로드 뒤 다시 검사
```

검사 대상은 이미지 링크뿐이다. 증거 텍스트 파일(`.txt` 등)로 가는 일반 링크 `[bench.txt](…/evidence/…)` 는
이미지가 아니므로 그대로 둔다. 이미지 확장자(webp·png 등) 파일을 일반 링크나 blob 주소로 쓰면 실패한다.

### 프론트엔드 형식

이미지는 반드시 `.webp`다. 공개 저장소는 기본 브랜치 기준 raw URL, 비공개 저장소는
이슈 웹 UI에서 생성한 `user-attachments` URL 을 쓴다.

```markdown
## 작업 요약

<무엇을 왜 바꿨는지 3줄 이내>

## 변경 전후

| 전 | 후 |
| --- | --- |
| ![주문 목록 - 전](<before inlineUrl>) | ![주문 목록 - 후](<after inlineUrl>) |

빨간 박스가 변경 구간입니다. 상태 배지의 색과 라벨이 바뀌었습니다.

## 변경 파일

- `src/features/orders/OrderRow.tsx` — 상태 매핑 수정
- `src/shared/status.ts` — 매핑 테이블 추가

## 검증

- `yarn lint` / `yarn type-check` / `yarn build` 통과
- 1440x900 · 390x844 양쪽 확인

## 남은 이슈

- <없으면 "없음">
```

### 백엔드 형식

```markdown
## 성능 비교

| 지표 | 전 | 후 | 변화 |
| --- | ---: | ---: | ---: |
| p95 (ms) | 1,240 | 180 | **-85%** |
| 쿼리 수 | 41 | 3 | **-93%** |
| 메모리 (MB) | 210 | 215 | +2% |

측정: `oha -n 200 -c 10`, 3회 중앙값. 원본은 `.issue/59/evidence/`.
```

### 규칙

- 표의 숫자는 우측 정렬하고 변화율을 굵게 쓴다.
- 측정하지 않은 항목은 빈칸이 아니라 `미측정 (사유)`.
- 이미지가 4장을 넘으면 `<details>` 로 접는다.
- webp 는 장당 500KB, 총합 5MB 를 넘기지 않는다. 넘으면 `--quality 70` 이나 `--width` 축소로 다시 찍는다.
- 동영상은 커밋하지 않는다.

## 8. 확인

코멘트 URL 을 열어 **이미지가 실제로 렌더링되는지** 확인한다. 로그인된 브라우저를 사용할 수
없으면 코멘트 URL 을 사용자에게 보여주고 AskUserQuestion 으로 확인받는다.
렌더링 확인은 게시 성공 확인이다. 구현 결과의 검토·승인은 13단계에서 별도로 받으며,
승인 전에는 `issue-end` 로 넘어가지 않는다.

```text
질문: issue-start 11단계(이슈 리포트 코멘트)입니다. 이슈 코멘트의 이미지가 잘 보이나요?
- 잘 보인다 (권장 경로)   이대로 issue-end 로 넘어갑니다
- 깨져 보인다             아래 원인 셋을 순서대로 확인해 고칩니다
```

깨졌다면 원인은 셋 중 하나다.

1. 미러 push 가 안 됐다 → `evidence-mirror` 출력의 `pushed` 확인
2. `--mirrorRef` 를 안 넘겼다 → 폴백 브랜치인데 기본 브랜치 URL 을 썼다
3. private 저장소다 → 웹 UI 업로드로 전환

기존 리포트를 수정할 때는 [report-and-pr 8단계의 리포트 코멘트 갱신 절차](../../issue-end/references/report-and-pr.md)를 따른다. 게시 전에 수정할 댓글 ID를 고정한다. 쓰기 결과와 무관하게 그 ID에서 이번 마커와 작성자를 확인할 때만 성공이다. 확인하지 못하면 다시 쓰지 않는다.

## 9. 메인 체크아웃 최신화

미러는 임시 워크트리에서 `origin/<base>` 로 **곧장** push 한다. 사용자의 메인 폴더(기본 브랜치가 걸린 주 체크아웃)는 그 커밋을 모른 채 남는다. 이슈를 여러 번 돌리면 로컬이 몇 커밋씩 뒤처지고, 그 사이 로컬 커밋이 하나라도 생기면 갈라져서 나중에 받아오기가 실패한다.

그래서 미러 push 직후에 받아온다.

```bash
node <skill>/scripts/issue-start.mjs sync-base
```

안전할 때만 받아온다. 이 명령은 **브랜치를 갈아타지 않고, 임의로 치워두지 않으며, 실패하면 원래 상태로 되돌린다.** 실행 전 `git status` 에 나온 파일은 성공하든 실패하든 그대로 남는다. 흐름을 막는 단계가 아니라서 어떤 경우에도 그냥 넘어간다.

### 출력

```json
{ "ok": true, "base": "main", "branch": "main", "received": 3 }
```

| 필드 | 의미 |
| --- | --- |
| `ok: true` | 받아왔다. `received` 가 새로 온 커밋 수 (0 이면 이미 최신) |
| `skipped` | 안전하지 않아 건너뛰었다. 아래 표대로 AskUserQuestion 으로 사용자에게 묻는다 |
| `dirtyPaths` | 무엇이 막았는지. `skipped: "dirty"` 일 때 나온다. 이름이 `/` 로 끝나면 메인 폴더 안에 있는 다른 저장소다 |
| `discarded` | 받아올 내용과 같아서 받아온 것으로 처리한 파일들. 파일은 다시 쓰지 않는다 |
| `restored` | 실패 후 원래 상태인지 (`conflict` / `error` 일 때만 나온다) |
| `kept` | 로컬 커밋이 바꿨거나 권한·줄바꿈이 달라, 받아온 내용 대신 실행 전 상태로 남긴 파일들. 있을 때만 나온다 |
| `unrestored` | 쓰다가 막힌 뒤 실행 전과 달라진 채 남은 것들. 이미 덮인 gitignore 대상 파일과, 실행하는 사이 사용자가 고친 파일도 들어간다. `error` 일 때만 나올 수 있다. `reason` 과 함께 사용자에게 그대로 알린다 |

### 우리가 만든 파일은 알아서 정리한다

이 스킬군은 `.gitignore` 에 `.issue` 블록을 넣고 증거를 쌓은 뒤, **바로 그 둘을 미러 커밋으로 올린다.** 그래서 첫 실행부터 "저장 안 된 변경이 있다"로 막히는데, 실제로는 받아올 내용과 같은 파일이다.

내용이 글자 하나까지 같으면 파일은 그대로 두고 받아온 것으로 처리한다(`discarded` 에 남는다). **한 글자라도 다르면 손대지 않는다** — 사용자의 작업일 수 있기 때문이다. 그때 `dirtyPaths` 에 그 경로가 담긴다.

### 건너뛴 이유별 대응

`skipped` 가 있으면 **문제 보고 형식 다섯 줄**로 알리고 AskUserQuestion 으로 함께 정한다. 전문 용어를 그대로 쓰지 않는다. `other-branch` 와 `no-main-checkout` 은 예외다. 정할 것이 없으므로 묻지 않고 한 줄로 알린다.

#### `dirty` — 저장 안 된 변경이 있다

```text
상황      증거 이미지는 이미 기본 브랜치에 올렸습니다.
문제      메인 폴더에 아직 저장하지 않은 변경이 있어서 최신 내용을 받아오지 못했습니다.
          막은 파일: <dirtyPaths 목록>
멀쩡한 것  코드 변경, 커밋, 이슈 코멘트는 모두 정상입니다. 잃은 것은 없습니다.
원인      받아오기는 폴더가 깨끗할 때만 안전해서 일부러 멈췄습니다.

질문: issue-start 12단계(메인 체크아웃 최신화)입니다. 메인 폴더를 최신으로 맞출까요?
- 잠시 치워두고 받아오기 (권장)   변경을 잠깐 보관했다가 받아온 뒤 그대로 되돌려 놓습니다.
- 지금은 그냥 두기               나중에 직접 받아오시면 됩니다. 지금 작업에는 영향이 없습니다.
- 무엇이 바뀌었는지 먼저 보기      목록을 보여드리고 다시 여쭙겠습니다.
```

"잠시 치워두고 받아오기" 를 고르면 이 순서로 한다. 되돌리기까지 끝내야 완료다.

```bash
git -C <메인 경로> stash push -u -m "issue-sync"
node <skill>/scripts/issue-start.mjs sync-base
git -C <메인 경로> stash pop
```

`stash push` 가 `No local changes to save` 를 내면 치워진 것이 없으니 **`stash pop` 을 하지 않는다.** 사용자가 전에 넣어 둔 다른 stash 가 나온다. 막은 이름이 서브모듈이면 stash 로는 치워지지 않는다. 서브모듈은 받아올 내용이 그 폴더를 없앨 때만 막으므로, 아래의 "폴더를 옮긴 뒤 받아오기" 로 묻는다.

`stash pop` 이 충돌하면 **그 사실을 즉시 알린다.** 사용자의 변경이 stash 에 남아 있다는 것과 꺼내는 명령을 함께 준다.

`dirtyPaths` 에 `/` 로 끝나는 이름이 있으면 **"잠시 치워두고 받아오기" 를 선택지에서 뺀다.** stash 는 중첩 저장소를 치우지 않고 `.gitignore` 만 되돌려서, 이어지는 `sync-base` 가 그 저장소 안의 파일을 덮을 수 있다. 대신 아래를 권장안으로 묻는다.

```text
- 폴더를 옮긴 뒤 받아오기 (권장)   <이름> 은 메인 폴더 안에 있는 다른 저장소입니다. 메인 폴더 밖으로 옮기고 그 자리에 같은 이름의 빈 폴더를 만들어 두시면 다시 받아옵니다.
```

#### `conflict` — 내용이 갈라졌다

```text
문제      내 컴퓨터의 기본 브랜치와 서버의 기본 브랜치가 서로 다른 방향으로 갈라졌습니다.
멀쩡한 것  이미 원래 상태로 되돌려 놨습니다. 망가진 것은 없습니다.

질문: issue-start 12단계(메인 체크아웃 최신화)입니다. 어떻게 할까요?
- 갈라진 부분 같이 보기 (권장)   어떤 커밋이 서로 다른지 보여드리고 정리 방법을 정합니다.
- 서버 것으로 맞추기            내 컴퓨터에만 있는 커밋이 사라집니다. 목록을 먼저 보여드립니다.
- 지금은 그냥 두기              나중에 정리하셔도 됩니다.
```

**"서버 것으로 맞추기" 는 되돌릴 수 없다.** 사라질 커밋 목록을 먼저 보여주고 AskUserQuestion 으로 한 번 더 확인받는다. 출력의 `localOnly` 가 그 목록이다.

```bash
git -C <메인 경로> log --oneline origin/<base>..HEAD    # 사라질 커밋
```

AskUserQuestion 으로 확인을 받은 뒤에만 실행한다. 확인 없이 `reset --hard` 를 돌리지 않는다.

#### `other-branch` — 메인 폴더가 다른 브랜치에 있다

묻지 않는다. 사실만 한 줄 알리고 넘어간다.

```text
issue-start 12단계(메인 체크아웃 최신화)입니다. 메인 폴더가 <브랜치> 에 있어서 기본 브랜치를 받아오지 않았습니다. 그 폴더는 건드리지 않았습니다.
```

**메인 폴더의 브랜치를 바꾸지 않는다.** 바꾸자고 제안하지도 않는다. 메인 폴더가 기준 브랜치가 아닌 브랜치에 머무는 것은 사용자가 고른 상태이고, 이슈 작업은 워크트리에서 하므로 메인 폴더를 옮길 이유가 없다.

#### `error` — 받아오기 자체가 실패했다

원문 오류는 `reason` 에 들어 있다. 네트워크 오류나, 실행하는 사이 브랜치가 바뀐 것이면 아래처럼 묻는다. 먼저 정리해야 풀리는 것(stage 된 변경, 남은 `index.lock`, 멈춰 있는 `git am`, pre-rebase 훅의 거부, 쓰기 권한, `rebase.rebaseMerges` 를 켠 저장소의 로컬 merge 커밋, git 2.41·2.42 의 `merge-tree` 실패)이면 무엇을 정리할지 쉬운 말로 알리고, 첫 선택지를 "정리한 뒤 다시 시도 (권장)" 로 바꾼다.

```text
질문: issue-start 12단계(메인 체크아웃 최신화)입니다. 다시 시도할까요?
- 한 번 더 시도 (권장)
- 지금은 그냥 두기
- 무슨 오류인지 보기
```

#### `no-main-checkout` — 메인 폴더를 못 찾았다

드문 경우다. 사실만 한 줄 알리고 넘어간다. 이 단계 때문에 마무리를 멈추지 않는다.

### 마무리 보고에 결과를 남긴다

안내가 아니라 **결과**를 적는다. 무엇을 했는지 사용자가 알아야 한다. 상황에 따라 "동기화" 행에는 아래 셋 중 하나만 들어간다.

| 항목 | 내용 |
| --- | --- |
| **동기화** | 정상 최신화 — 기본 브랜치 최신화 완료 (3 커밋 받음) |
| **동기화** | 이미 최신 — 이미 최신이었습니다 |
| **동기화** | 건너뜀 — 메인 폴더에 저장 안 된 변경이 있습니다. 막은 파일을 정리한 뒤 `sync-base` 를 다시 실행하면 됩니다 |
