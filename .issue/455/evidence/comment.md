## 작업 요약

- 한 줄 중첩 목록의 체크박스를 완료 기준으로 인식하도록 Markdown 컨테이너 처리를 수정했습니다.
- 빈 체크박스와 인용·코드 펜스 안의 예시는 계속 거부합니다. 여러 줄 인용 처리 회귀도 수정했습니다.

## 변경 전후

- 변경 전: 탭·공백·번호 목록으로 시작하는 세 한 줄 중첩 체크박스를 모두 거부했습니다.
- 변경 후: 세 형식은 인정하고, 빈 체크박스·인용·코드 펜스는 계속 거부합니다.
- 화면 변경이 없어 이미지는 생략했습니다. 원본 결과는 `evidence/before/behavior.txt`와 `evidence/after/behavior.txt`에 기록했습니다.

## 변경 파일

- `tools/shared/issue-media.mjs` 및 스킬별 공유 사본 — 목록·인용 컨테이너 처리
- `skills/issue-create/scripts/issue-create.test.mjs` — 회귀 테스트
- 세 capability bundle — 공유 파일 해시 갱신
- `docs/platforms.md` — 공식 플랫폼 실측 결과

## 검증

- 독립 코드 리뷰: 10개 파일, critical 0 / high 0 / medium 0 / low 0.
- `sh scripts/check-shared.sh`: 공유 모듈 76개 사본과 에이전트 7개 사본 일치.
- `node scripts/build-phase-capability-bundle.mjs --check`: closure 127개와 번들 3개 일치.
- 최종 커밋 `6d794384`에서 `sh scripts/release-check.sh`: 통과. 1,336개 중 1,334개 통과, 실패 0, 건너뜀 2. 공유 사본·bundle·platform-table·verify-distribution 검사 모두 통과.
- Linux aarch64 공식 플랫폼 실측: 1,336개 테스트 중 1,334개 통과, 실패 0, 2개 건너뜀(`pwsh` 없음). macOS·Windows 실행은 이 환경에서 수행하지 않았습니다.

## 남은 이슈

- 없음.
