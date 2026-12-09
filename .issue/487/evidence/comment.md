## 작업 요약

- `issue-plan`의 Ready와 Wave는 본문 선행만 반영하는 현재 동작을 유지합니다.
- ADR-020 착수 게이트는 본문 선행과 GitHub Blocked by를 함께 보고 Parent·sub-issue도 확인한다는 차이를 세 문서에 명시했습니다.
- Ready는 착수 허가가 아니며, 착수 가능 여부는 `issue-start.mjs gate <번호>`로 확인합니다.

## 변경 전후

- 변경 전: 스킬 문서가 대체된 ADR-012와 본문 선행을 의존 관계 전체의 정본으로 설명했습니다.
- 변경 후: 프로젝트의 본문 기반 계산과 ADR-020 착수 게이트를 구분합니다.
- 문서 변경이므로 화면 캡처와 성능 측정은 적용하지 않았습니다. 전후 관련 문구는 증거 폴더의 `before/document-baseline.txt`와 `after/document-baseline.txt`에 기록했습니다.

## 변경 파일

- `skills/issue-plan/SKILL.md`
- `skills/issue-plan/references/plan-format.md`
- `README.md`

## 검증

- `node --test skills/issue-plan/scripts/*.test.mjs`: 174개 통과, 실패 0개.
- `git diff --check`: 통과.
- 별도 검토자가 세 문서를 실제 계산 코드와 ADR-020에 대조했으며 오류를 발견하지 못했습니다.
- `issue-review` 자동 리뷰는 ocr의 Markdown 미지원으로 건너뛰었습니다.

## 남은 이슈

- 없음.
