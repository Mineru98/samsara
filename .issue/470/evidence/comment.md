## 작업 요약

- herdr가 추적하는 배치의 PR에 대해 `judgeLabelEvidence`로 현재 HEAD·base·관리 라벨과 신뢰 작성자의 표식을 대조하고, 판정된 `review:human`을 참고 목록에서 먼저 표시합니다.
- `review:blocked`, `review:stale`, 미판정과 배치 보류 사유를 표시합니다. 상세 차단 사유가 표식에 없으면 사용자 결정에 따라 확인 불가로 표시합니다.
- 참고 표시는 승인 근거가 아닙니다. 기존 승인 가드, 통합 검증, merge 순서와 이슈 종료 절차는 유지했습니다.

## 변경 전후

- 전: 기존 승인 가드 테스트 47건이 통과했고 리뷰 참고 목록은 없었습니다.
- 후: 배치 내부·외부 PR과 신뢰 표식, 오래된 HEAD·base, 댓글 페이지, 보류 상태, 기존 승인 가드를 테스트했습니다. `before/`, `after/`에 테스트 결과를 보존했습니다.
- 화면 변경이 아닌 CLI와 오케스트레이션 작업이므로 스크린샷과 바운딩 박스는 해당하지 않습니다. 외부 게시용 로그에서는 테스트용 비밀 형식 문자열과 로컬 경로를 가렸습니다.

## 변경 파일

- `skills/herdr-orch/` — 배치 리뷰 표시, 신뢰 계정 설정 및 참고 화면 전달
- `skills/issue-merge/` — 기존 claim 응답의 참고 범위 정보와 표시 지침
- `tools/shared/review-label-evidence.mjs`, `skills/pr-review/scripts/` — 기존 판정 함수의 단일 공유 원본과 공개 export 유지
- `docs/platforms.md` — 실제 릴리즈 검사 결과

## 검증

- `sh scripts/release-check.sh .issue/470/release-tap-final` — 2,539건 중 2,537 통과, 실패 0, skip 2. 공유 모듈·capability bundle·플랫폼 표·배포 검사 모두 통과.
- `node scripts/platform-table.mjs` 및 `--check` — 코드 트리 `2f8044dbcc29` 실측과 해시 확인. 배포 검사 pass 12, fail 0, not-run 2.
- 단독 설치 재현 검사와 판정·신뢰 설정 집중 검사 통과. 독립 리뷰 대상 23개 파일, critical/high/medium/low 지적 0건.
- skip 2건은 PowerShell 부재입니다. macOS·Windows 실행은 Linux 환경에서 수행하지 않았습니다.
- 이전 전체 실측에서 SIGINT 테스트 1건이 실패했습니다. 실패 assertion은 기록되지 않아 원인을 확정하지 못했습니다. 해당 테스트 단독 재실행과 이후 전체 재측정·릴리즈 검사는 통과했습니다.

## 남은 이슈

- 기존 자동 승인 조건을 유지하므로 사용자가 참고 표를 승인 전에 반드시 확인한다고 보장하지 않습니다.
- 이미 merge된 뒤 복구가 필요한 PR은 승인 대상 참고 목록에서 제외됩니다.
