# 기존 글의 attribution 줄 정리

이미 GitHub 에 올라간 이슈 본문, PR 본문, 이슈·PR 코멘트, PR 리뷰 본문, 리뷰 코멘트, 릴리즈 노트에서 Claude Code attribution 줄만 지운다.
대상 형태는 `create-and-handoff.md` 의 금지 목록과 같다. 줄 전체가 그 형태일 때만 지우고, 코드 펜스 안의 예시와 나머지 본문은 그대로 둔다.
PR 본문까지 다루므로 GitHub 저장소에서만 쓴다. `gh` 로그인이 필요하다.

## 1. 검색과 dry-run

```bash
node <skill>/scripts/attribution-cleanup.mjs                    # 현재 저장소
node <skill>/scripts/attribution-cleanup.mjs --repo owner/name  # 다른 저장소
```

`--repo` 값이 없거나 `--` 로 시작하면 아무것도 조회하지 않고 사용법 오류(exit 1)로 끝난다.

아무것도 바꾸지 않는다. 찾은 글마다 종류(`issue` / `pr` / `comment` / `review` / `review-comment` / `release`), 번호, 주소, 지울 줄을 출력하고 마지막에 `FOUND=<글 수>` 를 남긴다. 종류 칸은 가장 긴 `review-comment` 폭에 맞춘다.
PR 리뷰는 GraphQL 로 PR 100개씩 한 번에 받고, 리뷰가 100개를 넘는 PR 만 REST 로 다시 받는다.

```text
pr             #181  https://github.com/owner/repo/pull/181
    16행: 🤖 Generated with [Claude Code](https://claude.com/claude-code)
FOUND=1
(dry-run) 아무것도 바꾸지 않았다. 승인받은 뒤 --apply 로 다시 실행한다.
```

`FOUND=0` 이면 정리할 것이 없다고 보고하고 끝낸다.

## 2. 승인

목록을 그대로 보여 주고 AskUserQuestion 으로 승인을 받는다. 남의 글도 고치게 되므로 승인 없이 적용하지 않는다.

```text
질문: 위 <n>개 글에서 attribution 줄만 지울까요?
- 지운다 (권장)   목록의 줄만 지우고 본문을 다시 올립니다
- 그만둔다        아무것도 바꾸지 않습니다
```

## 3. 적용

```bash
node <skill>/scripts/attribution-cleanup.mjs --apply
```

적용 직전에 다시 검색하므로 dry-run 뒤에 바뀐 글도 최신 본문 기준으로 고친다. 글마다 `✓ <번호> 정리` 를, 끝에 `APPLIED=<글 수>` 를 출력한다.
적용 뒤 dry-run 을 한 번 더 돌려 `FOUND=0` 을 확인한다.
