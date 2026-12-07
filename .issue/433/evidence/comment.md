## 작업 요약

- Yamato 충돌 마커 예시를 들여쓰고 역할 사본을 원본에서 다시 생성했습니다.
- 플랫폼 표를 변경된 코드 트리에서 재측정하고 릴리즈 검사 전에 재측정할 시점을 문서에 적었습니다.

## 변경 전후

- 변경 전 플랫폼 표는 코드 트리 불일치로 실패했고, 기존 역할 사본은 충돌 마커 경고 4건을 냈습니다.
- 변경 후 플랫폼 표 검사와 변경분 `git diff --check`가 통과했습니다. 원본 측정 결과는 `.issue/433/evidence/before.txt`와 `.issue/433/evidence/after/`에 있습니다.

## 검증

- `sh scripts/release-check.sh`: 통과. PowerShell 부재로 2건 건너뜀. macOS와 Windows는 이 Linux 환경에서 실행하지 않았습니다.
- `node scripts/build-skill-agents.mjs --check`, `sh scripts/check-shared.sh`, `git diff --check origin/main...HEAD`: 통과.
- 독립 리뷰: TOML 파일 2개 검토, 지적 0건. Markdown 파일은 OCR이 리뷰 대상에서 제외했습니다.

## 남은 이슈

- 다른 코드 변경이 합쳐져 코드 트리가 바뀌면 릴리즈 검사 전에 플랫폼 표를 다시 측정해야 합니다.
