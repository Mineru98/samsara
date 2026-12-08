## 작업 요약

- 이슈 브랜치 생성, 편집과 직접 커밋에 착수 gate 기록을 검사하는 hook을 적용했습니다.
- 줄 연속과 `--allow-pending-predecessors` 토큰의 두 리뷰 지적을 수정했습니다.
- 실제 충돌 경로에만 병합 중 편집 예외를 적용하고 셸 해석의 한계를 문서화했습니다.

## 변경 전후

- 전: hook 설정에 착수 gate 검사가 없었습니다. 원본은 `evidence/before/hook-config.json`입니다.
- 후: 설정에 `start-gate.mjs`가 추가됐습니다. 원본은 `evidence/after/hook-config.json`입니다.
- 화면 변경이 아니라 이미지와 바운딩 박스는 적용하지 않았습니다.

## 검증

- 전체 테스트 1798개 통과, 0개 실패, 2개 건너뜀. 건너뛴 이유는 `pwsh` 부재입니다.
- 스킬 크기, 공유 모듈, capability bundle과 `--plugin` 없는 배포 검사가 통과했습니다. 실제 마켓플레이스 설치와 macOS·Windows 검사는 실행하지 않았습니다.
- 실제 Claude Code 2.1.339의 격리 저장소에서 gate 없는 Write와 브랜치 생성이 거부됐습니다. 공유 작성기로 만든 합성 ready 기록에서는 Write와 직접 커밋이 실행됐습니다. 합성 기록은 원격 gate 조회 결과가 아닙니다.
- Codex 실제 호스트는 검증하지 않았습니다. 검증 요약은 `evidence/after/test-results.txt`와 `evidence/after/claude-code.json`에 있습니다.

## 남은 이슈

- 최종 독립 리뷰는 HIGH 2건과 MEDIUM 2건을 보고했습니다. HIGH는 Bash ANSI-C 인용을 이용한 커밋 및 override 토큰 우회입니다. 사용자는 새 셸 변형 우회를 이번에 수정하지 않고 한계 문서와 `version:0.4.6` 후속 이슈 초안으로 수용했습니다.
- MEDIUM 2건은 사용자가 명시적으로 허용한 보수적 차단과 무해한 명령의 오탐입니다. 리뷰 severity는 유지했으며 `review.json`의 판정은 `failed`입니다.
- 후속 이슈 초안은 아직 등록하지 않았습니다. hook은 보안 경계가 아닙니다.
