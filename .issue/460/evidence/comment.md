## 작업 요약

`--plugin`으로 전달한 linked worktree를 검사할 때 보안 테스트용 사본의 `.git`을 제거한 뒤 독립 Git 저장소를 초기화합니다. 원본 Git 메타데이터를 참조하지 않습니다.

## 변경 전후

임시 저장소와 임시 linked worktree에서 같은 재현을 실행했습니다. 실제 작업 중인 워크트리는 사용하지 않았습니다.

| 확인 항목 | 변경 전 | 변경 후 |
| --- | --- | --- |
| 원본 HEAD | 변경됨 | 유지됨 |
| 원본 인덱스와 상태 | 변경됨 | 유지됨 |
| staged 및 unstaged 파일 내용 | 유지됨 | 유지됨 |
| 보안 테스트 | 통과 | 통과 |

원본 출력은 `evidence/before/repro.txt`와 `evidence/after/repro.txt`에 있습니다. 화면 변경이 아니므로 이미지 캡처는 없습니다.

## 변경 파일

- `scripts/verify-distribution.mjs`: 테스트용 사본에서 루트 Git 메타데이터를 제거합니다.
- `scripts/verify-distribution.test.mjs`: 임시 linked worktree의 HEAD, 인덱스, 작업 파일과 보안 테스트 실행을 검증합니다.

## 검증

- `node --test scripts/verify-distribution.test.mjs`: 7개 통과.
- `node scripts/verify-distribution.mjs`: 구현 커밋 기준 HEAD 사본 검사 통과. 보안 테스트 321개 통과.
- 일반 설치본 사본에서 실제 보안 테스트 통과.
- 독립 코드 리뷰: 2개 파일 검토, 지적 없음.
- 실제 마켓플레이스 설치와 macOS·Windows 검사는 실행하지 않았습니다.

## 남은 이슈

없음.
