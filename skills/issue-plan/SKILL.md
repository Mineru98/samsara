---
name: issue-plan
description: 설계 문서나 로드맵을 GitHub 이슈 계획으로 나누고 승인 뒤 등록·재개·검증한다.
---

# Issue Plan

GitHub 전용 대량 계획·등록 및 Projects 설정 경로다. 계획은 초안이다. 등록 후 `project`·`sync`는 이슈 본문 `## 선행 이슈`를 기준으로 계산한다. 착수 게이트는 [ADR-020](../../docs/architecture/0.4.0/adr/ADR-020-relationship-start-gate.md)에 따라 본문 선행과 GitHub Blocked by를 함께 보고 Parent·sub-issue도 확인한다. `issue-create` 형제 스킬이 없거나 Jira 공급자이면 등록하지 않는다.

## 절차

1. `~/.issue/settings.json`의 `provider.type`이 `jira`면 GitHub 전용임을 설명하고 중단한다. 설정이 없으면 GitHub를 사용한다. 설계 문서와 요청을 읽고 대상 저장소와 버전을 확인한다.
2. `../issue-create/references/split-requests.md`의 판정 순서로 독립적인 원자 후보를 추출한다. 이 스킬에는 5건 상한을 적용하지 않고 전체 분할안을 사용자에게 승인받는다. 원본에 없던 새 기능은 임의로 추가하지 않고 처리 방안을 확인한다.
3. 문서에 구현 순서가 있으면 우선하여 마일스톤과 선후 관계를 제안한다. 외부 게시 패키지나 API의 특정 버전에 의존한다면 실제 제공 범위를 확인하고 없는 부분은 별도 구현 이슈로 분리한다.
4. 초안을 쓰기 전에 대상 Git 저장소에서 다음 명령을 실행한다. `skill`을 이 스킬 폴더의 절대 경로로, `example`과 본문 파일명을 실제 경로로 바꾸고 작성할 모든 파일을 나열한다. 준비 스크립트는 모든 경로의 추적 여부와 기존 ignore 규칙을 검사하고 필요한 경우에만 해당 계획 폴더의 내용을 저장소 로컬 Git 제외 파일에 추가한다. 이 파일은 연결된 워크트리에서 공유되므로 `git-admin` 잠금 안에서 수정한다. 추적되는 `.gitignore`는 변경하지 않는다.

   ```sh
   root=$(git rev-parse --show-toplevel) || exit 1
   cd "$root" || exit 1
   node "$skill/scripts/prepare-drafts.mjs" .issue/plan/example/plan.json .issue/plan/example/P01.md || exit 1
   ```

   이미 추적 중이거나 다른 ignore 규칙 때문에 무시되지 않는 경로가 있으면 초안을 쓰지 않고 원인을 해결한다. 스크립트는 나열한 본문의 키에 해당하는 중복 검토 파일과 `tracking-duplicate-review.json`도 검사한다. 다른 파일이나 나중에 추가한 본문은 보장하지 않으므로 쓰기 전에 추적 여부와 ignore 상태를 별도로 확인한다. `ledger.json`과 `project.json`도 해당한다. 이후에도 같은 저장소 루트를 기준으로 `references/plan-format.md`에 따라 `.issue/plan/<plan-id>/plan.json`과 본문 초안을 작성한다. 다른 셸이나 파일 도구에서는 위에서 확인한 저장소 루트의 절대 경로를 사용한다. 초안 전문과 새 라벨·마일스톤 생성 범위를 사용자에게 제시한다. 이슈 번호 대신 `{{KEY}}` 토큰만 사용한다.
5. `node <이 스킬 경로>/scripts/issue-plan.mjs lint <plan.json>`을 실행한다. 모든 오류를 해소하고 다시 검사한다. 출력된 마일스톤 재배정안은 제안일 뿐이므로 사용자 승인 없이 계획에 적용하지 않는다. Wave는 계산 결과이며 계획에 저장하지 않는다.
6. 분할안, 초안 전문, 등록 실행을 각각 승인받는다. 새 라벨·마일스톤 범위도 등록 전에 확인받는다. 초안 승인 전에 `node <이 스킬 경로>/scripts/issue-plan.mjs register <plan.json> --dry-run`으로 모든 본문의 `issue-create` 호환성을 확인한다. 호환되지 않는 본문은 변환하거나 검사를 건너뛰지 않고 등록 전에 고쳐 다시 승인받는다.
7. 최초 등록과 재개할 때마다 `register <plan.json> --dry-run`의 `VERSION_LABEL_PLAN`에서 복구할 이슈와 라벨 생성 여부를 보여주고 실행 승인을 받는다. 승인 후 같은 출력의 `VERSION_LABEL_APPROVAL` 값을 `register <plan.json> --approve-label-plan <값>`으로 전달한다. 실행 직전 계획이 달라지면 중단하고 새 미리보기를 승인받는다. 선행부터 등록하며 실패한 항목의 후행은 보류하고 독립 항목은 계속한다. 중복 후보가 있으면 `references/plan-format.md`의 검토 파일을 작성하고 다시 승인받는다.
8. 등록 후 본문 수동 수정 안내가 나오면 출력된 이슈를 열고 다른 편집을 보존하면서 각 토큰을 안내된 링크로 치환한다. 미등록 대상은 등록 후 치환한다. 관계 연결이 보류된 이슈는 먼저 연결 재시도를 완료한다. 재개할 때도 새 미리보기의 라벨 계획을 승인받고 `--approve-label-plan` 값을 전달한다. 백그라운드 작업의 완료 여부는 세션 상태가 아니라 `status <plan.json>`의 `PLAN_COMPLETE=1`로 판정하고 `verify <plan.json>`으로 실제 이슈의 제목·라벨·마일스톤·선후 관계와 문서 대응을 확인한다.
9. Projects 설정을 원하면 사용자에게 이름과 실행을 승인받고 `project <plan.json> --name <이름> --dry-run`으로 계획을 확인한 다음 `project <plan.json> --name <이름>`을 실행한다. 저장된 gh 인증의 `project` scope가 없으면 사용자가 직접 `gh auth refresh -h github.com -s project`를 실행한다. `GH_TOKEN`이나 `GITHUB_TOKEN`은 이 명령으로 갱신되지 않는다. 환경 변수 토큰의 권한을 확인할 수 없거나 부족하면 발급처에서 Projects 권한을 확인하고 필요하면 새 토큰을 설정한다. 스킬은 토큰을 갱신하지 않는다. 출력된 각 보기의 `MANUAL_GROUP_BY`를 GitHub 웹에서 설정한다.
10. 이슈 본문·라벨·닫힘 상태가 바뀌면 `sync <plan.json> --dry-run`으로 변경을 확인하고 `sync <plan.json>`으로 반영한다. 등록 항목이 보관되어 있으면 중단하므로 웹에서 복원한 뒤 다시 실행한다. Status와 Wave는 파생값이고 Area 항목값은 수동 관리한다. 프로젝트 연결 기록은 계획 폴더의 `project.json`이다.

`project`·`sync`의 Ready와 Wave는 본문 선행만으로 계산하는 현행 동작을 유지한다. 따라서 본문 선행이 모두 끝난 `status:open` 이슈는 GitHub Blocked by가 열려 있어도 Ready가 될 수 있다. Ready는 착수 허가가 아니므로 `issue-start.mjs gate <번호>`로 착수 가능 여부를 확인한다.

등록 기록은 계획 폴더의 `ledger.json`이다. 계획이나 대상 저장소가 바뀌면 재개하지 않는다. 생성 결과가 불확실하면 제목을 검색하고 자동 재생성하지 않는다. 후보의 실제 상태를 확인해 안전하게 조정한 뒤 재개한다. 로컬 잠금은 다른 컴퓨터나 GitHub 웹에서의 변경을 막지 못한다.
