## 작업 요약

resolver 요약·dry-run 이 `a.length > 200` 으로 지침을 추정해 200자 넘는 경로까지 `<지침>` 으로 가리던 문제를 고쳤습니다.
이제 `resolverInstructions()` 로 받은 지침 값과 같은 인자만 가립니다. argv 에 지침이 실리는 곳은 claude 의 `--append-system-prompt` 하나이고, codex 는 지침을 stdin 으로 넘기므로 경로는 모두 그대로 보입니다.

## 변경 전후

| 항목 | 전 | 후 |
| --- | --- | --- |
| 이슈 재현 절차(TMPDIR 190자) resolver 테스트 | 21건 중 **1건 실패** (공통 디렉터리 경로가 `<지침>`) | 22건 **전부 통과** (회귀 테스트 1건 추가) |
| codex dry-run, 209자 워크트리 경로 | `-C` 값이 `<지침>` | 경로 그대로 표시 |
| claude dry-run | `--append-system-prompt` 값만 `<지침>` | 같음 (지침만 가림) |

원본: [before/repro-test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/370/evidence/before/repro-test.txt) · [before/dry-run.txt](https://github.com/Mineru98/samsara/blob/main/.issue/370/evidence/before/dry-run.txt) · [after/repro-test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/370/evidence/after/repro-test.txt) · [after/dry-run.txt](https://github.com/Mineru98/samsara/blob/main/.issue/370/evidence/after/dry-run.txt) · [after/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/370/evidence/after/regression.txt)

화면 변경이 없는 CLI 출력 수정이라 이미지 캡처 대신 명령 출력 원본을 남겼습니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-resolver.mjs` — 길이 휴리스틱을 지우고 지침 값 동일성으로만 가림
- `skills/issue-merge/scripts/issue-merge-resolver.test.mjs` — 210자 워크트리 경로 dry-run 회귀 테스트 (수정 전 실패, 수정 후 통과 확인)
- `skills/{issue-start,issue-end,issue-merge}/contracts/issue-phase-capability-bundle-v1.json` — resolver 해시가 바뀌어 번들 재생성

## 검증

- `TMPDIR=<190자> node --test skills/issue-merge/scripts/issue-merge-resolver.test.mjs` 22/22 통과
- `TMPDIR=~/.cache/samsara-370-tmp node --test $(git ls-files '*.test.mjs')` tests 1050, pass 1038, **fail 0**, skipped 12 (Worktrunk·pwsh 미설치 환경 조건 skip, 이번 변경과 무관)
- `sh scripts/check-shared.sh` 통과, `node scripts/build-phase-capability-bundle.mjs --check` closure 99/99 · 3 copies match
- 코드 리뷰(issue-review, 별도 서브에이전트): 5개 파일 검토, critical 0 / high 0 / medium 0 / low 0

## 남은 이슈

- 완료 기준의 "수정 뒤 독립 QA(fe-qa) 재검증"은 오케스트레이터 QA cycle 2 에서 확인합니다.
