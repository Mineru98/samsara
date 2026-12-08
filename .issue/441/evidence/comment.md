## 작업 요약

- `issue-plan`에 위상 순서 등록, 재개 가능한 ledger, `status`, 읽기 전용 `verify`를 추가했습니다.
- 등록 전에 `issue-create --dry-run`으로 모든 초안의 호환성을 확인합니다. 유효한 계획 문법이라도 기존 본문 검사에 맞지 않으면 등록을 중단합니다.
- 생성 응답이 불확실하거나 생성 후 번호를 읽지 못하면 제목을 검색하고 재생성을 보류합니다. 관계 번호는 공용 파서로 대조하고 링크 대상과 추적 표도 확인합니다.

## 변경 전후

- [변경 전 CLI와 RED 테스트](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/441/evidence/before/register-red.txt): `register`·`status`가 없어 10건 실패했습니다. verify 사례는 등록 선행 단계에서 실패했습니다.
- [변경 후 CLI](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/441/evidence/after/cli.txt)와 [전체 테스트 원본](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/441/evidence/after/whole-tests.txt): 추적된 테스트 1,520건 중 1,518건 통과, 실패 0건, 2건은 `pwsh`가 없어 건너뛰었습니다.
- [create dry-run 실측](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/441/evidence/before/create-dry-run.txt): 첫 네 실행은 fake 저장소 식별 실패로 무효입니다. 이후 명시적 테스트 저장소에서 미치환 토큰 본문은 통과했고, 기본 섹션이 없는 본문과 HTML 표는 거부됐습니다. 임시 번호는 조회 실패 시 `DEPENDENCY_CHECK=incomplete` 경고를 냈습니다.
- [링크 검증 RED](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/441/evidence/after/review-links-red.txt)와 [GREEN](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/441/evidence/after/review-links-green.txt), [생성 복구 RED](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/441/evidence/after/recovery-red.txt)와 [GREEN](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/441/evidence/after/recovery-green.txt)을 보관했습니다.
- 화면·성능 변경이 아닌 CLI 기능이므로 이미지와 성능 수치는 측정하지 않았습니다. 로그의 개인 홈 경로와 보안 테스트용 문자열은 비식별 처리했습니다.

## 검증

- `git ls-files -z '*.test.mjs' | xargs -0 node --test`: 1,520건 중 통과 1,518건, 실패 0건, `pwsh` 부재로 2건 건너뜀.
- `node --test scripts/skill-size.test.mjs`: 통과. `node scripts/build-shared-modules.mjs --check`: 20개 원본과 82개 사본 일치.
- [커밋된 HEAD 배포 검증](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/441/evidence/after/distribution.txt): pass 12, fail 0, not-run 2. 실제 마켓플레이스 설치와 macOS·Windows 검사는 실행하지 않았습니다. 실제 linked worktree를 `--plugin`에 전달하지 않았습니다.
- 인자 없는 `node --test`는 테스트가 아닌 `scripts/release-check-run-test.mjs`를 인자 없이 실행해 실패했습니다. 별도 전체 `*.test.mjs` 검사는 위와 같이 통과했습니다. 수정 중 실행한 `sh scripts/release-check.sh`는 테스트 1,516건 중 실패 0건이었으나 오래된 Linux aarch64 플랫폼 표 때문에 최종 실패했습니다. 최종 커밋에서도 플랫폼 표 불일치를 재확인했습니다. 현재 장비에서 aarch64 결과를 대신 측정하지 않았습니다.
- fake `gh` 외 실제 GitHub 테스트 이슈·마일스톤을 만들지 않았습니다. 구현에서 `gh issue create`를 직접 호출하지 않고 `issue-create` CLI를 호출합니다.
- [최종 독립 리뷰](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/441/evidence/review.json): 검토 3/3 파일, critical 0, high 0, medium 1, low 0. 이전 리뷰의 추적 이슈 확정 실패 재개 및 관계 링크·추적 표 대응 지적은 수정했습니다.

## 남은 이슈

- `issue-create`가 버전 라벨 생성을 거부당해도 라벨 없이 이슈를 만들 수 있습니다. 이 경우 `status`는 완료로 표시할 수 있고 `verify`는 라벨 누락을 보고하지만 `register` 재실행이 라벨을 자동 보강하지 않습니다. 최종 독립 리뷰의 medium 지적으로 남깁니다.
- 본문을 읽은 직후 다른 기기에서 편집하면 `gh issue edit` 전에 생긴 변경을 덮어쓸 수 있습니다. 로컬 잠금은 다른 기기를 막지 못합니다.
- 범위 밖 후속 초안: 인자 없는 전체 테스트의 실행 도우미 오인, Linux aarch64 플랫폼 검증 기록 갱신, 원격 동시 수정 보호. 대상 버전은 `version:0.4.6`이며 아직 등록하지 않았습니다.
