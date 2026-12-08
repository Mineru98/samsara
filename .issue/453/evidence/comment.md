## 작업 요약

- `www.github.com` 명시 대상을 `github.com`과 동일하게 처리하고 `git+ssh://` origin을 인식합니다.
- GitHub 대상 조회에서 `gh` 미설치, 시간 초과, 비정상 종료를 구분해 알립니다.
- 테스트에서 외부 `GH_REPO`와 `GH_HOST`가 자식 프로세스에 영향을 주지 않게 했습니다.

## 변경 전후

| 확인 항목 | 변경 전 | 변경 후 |
| --- | ---: | ---: |
| 동일한 외부 환경 변수를 지정한 회귀 테스트 통과 | 67 | 77 |
| 실패 | 9 | 0 |

측정 명령: `GH_REPO=other/proj GH_HOST=enterprise.example node --test skills/issue-create/scripts/issue-create.test.mjs`. 변경 후에는 회귀 테스트 1개가 추가됐습니다. 원본 출력은 `.issue/453/evidence/before/test.txt`, `.issue/453/evidence/after/test.txt`에 있습니다. 공개 전 출력의 개인 홈 경로만 가렸습니다.

## 변경 파일

- `skills/issue-create/scripts/issue-create.mjs` — 대상 정규화 및 조회 오류 진단.
- `skills/issue-create/scripts/issue-create.test.mjs` — 회귀 테스트 및 환경 격리.
- `docs/platforms.md` — 릴리스 검사의 코드 트리 기준을 최종 코드로 재측정.

## 검증

- 독립 `issue-review`: 2개 파일 검토, critical/high/medium/low 지적 각 0건. 리뷰 대상 커밋 `1644896c`.
- 최종 커밋 `1644896c`에서 `sh scripts/release-check.sh` 통과: 66개 테스트 파일의 1,335건 중 1,333건 통과, 실패 0건, PowerShell 미설치로 2건 생략. 출력은 `.issue/453/evidence/after/release.txt`에 있으며 개인 홈 경로만 가렸습니다.
- 번들 폐쇄, 공유 파일 및 배포 검증 통과. 배포 검증의 실제 플러그인 설치와 다른 OS 검사는 실행하지 않았습니다(T40 2건).
- 화면 변경이 아닌 CLI 동작 수정이므로 이미지 캡처와 바운딩 박스는 해당하지 않습니다.

## 남은 이슈

- 없음.
