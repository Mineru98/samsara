## 작업 요약

macOS에서 저장소 검사를 막던 경로, 잠금 회수 테스트, watchdog 시간 제한과 Bash 호환성 문제를 수정했습니다. 저장된 macOS 설정보다 명시적인 `--distro fedora`가 우선하도록 고쳤으며, 명시적인 `--os macos`가 함께 주어지면 해당 운영체제가 우선합니다. 병렬 fetch 중 워크트리를 다른 커밋에서 만들 수 있는 경합을 수정했습니다. Windows 네이티브 저장소 검사는 지원하지 않는다고 문서화했습니다.

## 변경 전후

이전 macOS 측정에서는 66개 파일 중 65개만 끝났고, 측정한 파일 중 17개가 실패했습니다. recovery 테스트 한 파일은 30분이 지나도록 끝나지 않았습니다. 이전 원본은 `.issue/428/evidence/before/macos-issue417-release-check.log`와 `macos-issue417-remaining-files.txt`에 보관했습니다. 이전 측정과 이번 측정은 커밋과 장비 상태가 다릅니다.

최신 구현 커밋 `720d4b3854a4bebaa274a972cd30ac3c7aaa11f2`에서 Mac mini의 `sh scripts/release-check.sh`를 한 번 실행했습니다. macOS 26.5 arm64, Node.js v24.22.1, Git 2.50.1, Worktrunk 설치, PowerShell 미설치 환경입니다. 66개 테스트 파일에서 1,282건 통과, 실패 0건, 건너뜀 8건입니다. 일반 lock의 자동 회수를 지원하지 않아 관련 테스트 6건을 건너뛰었고, PowerShell이 없어 2건을 건너뛰었습니다. 전체 명령의 실측 시간은 1,490.54초입니다. 원본은 `.issue/428/evidence/after/macos-mini-release-current.log`에 있습니다.

비 Linux에서는 죽은 일반 lock 소유자의 자식이 살아 있는지 확인하지 못하면 ADR-007대로 `LOCK_OWNER_UNKNOWN`으로 보류합니다. 자식에게 토큰을 넘기지 않는 brief lock은 기존 정책대로 회수합니다. 격리 테스트에서는 보류된 lock을 확인하고 수동으로 정리한 뒤 복구하는 상황을 검증합니다. 비 Linux에서 자동 회수를 전제로 하는 병렬 테스트 2건과 해당 benchmark 항목은 사유와 함께 건너뜁니다.

## 검증

- Linux aarch64, 같은 커밋: 66개 테스트 파일에서 1,300건 통과, 실패 0건, 건너뜀 2건입니다. 배포본 검사는 통과 12건, 미실행 2건입니다. 원본은 `.issue/428/evidence/after/linux-release-current.txt`에 있습니다.
- Mac mini 배포본 검사는 통과 12건, 실패 0건, 미실행 2건입니다. 보안 테스트는 306건 모두 통과했습니다.
- MacBook Pro에서 같은 커밋으로 별도 배포본 검사를 실행해 통과 12건, 실패 0건, 미실행 2건을 확인했습니다. 원본은 `.issue/428/evidence/after/macos-book-distribution-current.log`에 있습니다.
- `check-shared`와 capability bundle 검사가 통과했습니다. 독립 코드 리뷰는 최신 커밋 기준 critical/high/medium/low 지적이 모두 0건입니다. 결과는 `.issue/428/evidence/review.json`에 있습니다.
- 중간 실패, 재실행 결과와 측정 조건은 `.issue/428/evidence/after/macos-targeted-context.txt` 및 `linux-test-context.txt`에 남겼습니다.

## 남은 이슈

- macOS와 Linux의 릴리스 명령은 테스트와 배포본 검사가 통과한 뒤에도 `platform-table --check`에서 exit 1입니다. 기존 Linux 플랫폼 표가 이전 측정 코드 트리를 가리키기 때문입니다. #445와 #439처럼 측정값을 임의로 갱신하지 않고 실제 불일치를 남겼습니다.
- Windows 네이티브 환경의 저장소 검사는 지원하지 않습니다. Windows 설치·실행의 지원 여부는 별도입니다.
