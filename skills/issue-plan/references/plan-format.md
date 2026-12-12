# 계획 초안 형식

`.issue/plan/<plan-id>/plan.json`과 같은 폴더의 직계 파일에 이슈 본문을 둔다. 등록 전 초안이다. 등록 후 `project`·`sync`는 이슈 본문의 선행 섹션을 기준으로 계산한다. 착수 게이트는 [ADR-020](../../../docs/architecture/0.4.0/adr/ADR-020-relationship-start-gate.md)에 따라 본문 선행과 GitHub Blocked by를 함께 보고 Parent·sub-issue도 확인한다. JSON과 본문은 BOM 없는 UTF-8 일반 파일이다. 본문 symlink와 경로 별칭은 허용하지 않는다.

```json
{
  "version": "version:0.4.5",
  "sources": ["docs/design.md"],
  "trackingIssue": false,
  "milestones": [
    {"name":"기반","description":"기반 구현","order":1},
    {"name":"확장","description":"기능 확장","order":2}
  ],
  "issues": [
    {"key":"P01","title":"[Plugin] 기반 구현","type":"enhancement","milestone":"기반","predecessors":[],"body":"P01.md"},
    {"key":"P02","title":"[Plugin] 기능 확장","type":"enhancement","milestone":"확장","predecessors":["{{P01}}"],"body":"P02.md"}
  ]
}
```

`P01.md`:

```markdown
## 설명

설정 검증을 추가한다.

## 선행 이슈

없음

## 후행 이슈

- {{P02}}
```

`P02.md`:

```markdown
## 설명

설정 적용 흐름을 추가한다.

## 선행 이슈

- {{P01}}

## 후행 이슈

없음
```

## JSON

최상위 필드는 필수 `version`, `milestones`, `issues`와 선택 `sources`, `trackingIssue`뿐이다. 객체마다 알 수 없는 필드와 디코딩 후 중복되는 필드를 거부한다.

- `version`은 `version:X.Y.Z`이며 각 숫자는 0 또는 선행 0 없는 ASCII 십진수다.
- `milestones`는 하나 이상의 `{name, description, order}`다. 이름은 고유하며 순서는 고유한 양의 안전 정수다. 비어 있는 마일스톤은 허용하지 않는다.
- `issues`는 하나 이상의 `{key, title, type, milestone, predecessors, body}`다. `key`는 고유한 `P01`~`P99`이며 `body`는 정확히 `<key>.md`다.
- 제목은 `[FE]`, `[BE]`, `[Agent]`, `[MCP]`, `[Plugin]`, `[Infra]`, `[Docs]` 태그와 공백 한 칸, 내용으로 쓴다. 분리 불가 예외는 중복 없는 태그를 이어 쓴다. 제목은 고유해야 한다. `type`에는 성격 라벨 하나만 지정한다. 쉼표나 큰따옴표를 넣거나 `status:` 또는 `version:`으로 시작할 수 없다.
- `milestone`은 정의된 이름과 정확히 같아야 한다. `predecessors`는 중복 없는 `{{Pnn}}` 배열이며 없으면 `[]`다.
- `sources`는 문서 경로 문자열 배열이며 `trackingIssue`는 boolean이다. 둘 다 생략할 수 있다.

문자열 필드는 비어 있지 않은 한 줄이어야 한다. 양끝 ASCII 공백, 제어·포맷 문자와 ASCII 공백 외의 Unicode 공백은 허용하지 않는다.

## 본문

LF 줄바꿈과 마지막 LF가 필수다. 탭, CR, 줄 끝 공백, 공백만 있는 줄을 허용하지 않는다. 본문은 설명 섹션 하나 이상 다음에 `## 선행 이슈`, `## 후행 이슈`를 각각 한 번씩 쓴다. 제목과 내용 사이, 섹션 사이에는 빈 줄 하나를 둔다. 관계가 없으면 `없음`만 쓰고, 있으면 `- {{Pnn}}`을 한 줄에 하나씩 쓴다. 중복과 다른 목록 기호는 허용하지 않는다.

설명 섹션은 `## 배경`, `## 설명`, `## 요구사항`, `## 현재 동작 / 기대 동작`, `## 재현 조건`, `## 완료 기준`, `## 영향 범위 (추정)`, `## 참고` 순서 중 필요한 것을 각각 한 번만 쓴다. 각 섹션에는 내용이 있는 행이 필요하다. 일반 문장, `- ` 목록, `- [ ] ` 또는 `- [x] ` 체크리스트를 쓸 수 있다. 들여쓰기와 중첩 목록은 허용하지 않는다.

설명 행의 내용은 비어 있거나 공백으로 시작·끝날 수 없다. 일반 텍스트에서는 `< > [ ] { } # * _ ~`, 백틱, 역슬래시, `&`, `|`를 그대로 쓸 수 없다. 인라인 코드는 백틱 한 쌍으로 감싸고 비어 있지 않아야 한다. 인라인 코드 안에서도 `<`, `>`, `[`, `]`, `{`, `}`는 허용하지 않으므로 배열 접근 등 대괄호 표현은 일반 문장으로 풀어 쓴다. 일반 HTTP(S) URL, `<URL>`, `[표시](URL)` 또는 `[표시](#anchor)` 링크를 쓸 수 있다. URL은 소문자 `http://` 또는 `https://`로 시작하고 호스트가 있어야 하며 사용자 정보, `%` escape, `/issues`와 `/pull` 경로 세그먼트를 허용하지 않는다. anchor는 ASCII 영숫자·`_`·`-`만 쓴다.

HTML은 목록이 아닌 한 줄 전체에 균형 잡힌 요소 하나만 쓸 수 있다. 태그는 소문자 `div`, `table`, `tr`, `td`, `p`, `code`, `details`, `summary`뿐이며 속성은 `details`의 ` open`과 `div`의 ` style="color: #HEX"`만 허용한다. 색상은 3·4·6·8자리 ASCII 16진수다. 태그는 같은 줄에서 순서대로 닫는다.

관계 토큰은 관계 목록에서만 쓴다. 설명과 제목의 `선행 이슈`, `후행 이슈`, `P01`, `TEAM-12`, `#123`, 독립된 `TODO`, `TBD`, `FIXME`와 자리표시자는 거부한다. URL의 `TODO`와 숫자 fragment는 허용하지만 URL 안의 계획 key나 이슈 경로는 허용하지 않는다. 식별자를 쓰지 않은 자연어의 의존 의미는 자동 추론하지 않는다. 실제 제약은 JSON과 본문 양쪽 관계 섹션에 명시한다.

## 결과

`lint`는 `KEY=JSON값` 형식으로 출력한다. JSON 선행, 본문 선행, 반대편 본문 후행이 같은 간선을 선언해야 한다. 오류가 있으면 `ERROR`와 `RESULT="invalid"`, exit 2를 내며 `WAVE`는 출력하지 않는다. 유효하면 위상 순서의 1 기반 `WAVE`와 `RESULT="valid"`, exit 0을 낸다. 확정된 비순환 그래프의 마일스톤 역전에는 자동 적용하지 않는 `SUGGESTION`을 출력한다. 순환이나 불확실한 관계가 있으면 제안을 유보한다.

## 중복 검토

`register <plan.json> --dry-run`은 본문 호환성과 항목별 검색 후보를 보여 주며 원격에 쓰지 않는다. 후보가 있으면 내용을 검토하고 승인받은 뒤 계획 폴더에 `<key>-duplicate-review.json`을 둔다. 추적 이슈의 파일명은 `tracking-duplicate-review.json`이다. `targets`에는 검색된 번호를 빠짐없이 한 번씩 적는다. 새 항목과 각 후보의 `subject`, `outcome`, `scope`, `acceptance`를 검토해 채운다. 알 수 없는 항목은 자동 등록하지 않는다. 네 항목이 모두 일치하면 `issue-create`가 중복 결정을 요구하며 자동 등록을 막는다.

```json
{
  "candidate": {"title":"[Plugin] 새 작업","subject":"설정","outcome":"검증","scope":"계획","acceptance":"검증 성공"},
  "targets": [{"number":123,"status":"open","subject":"설정","outcome":"저장","scope":"계획","acceptance":"저장 성공"}]
}
```

최초 등록과 재개 전에 `--dry-run`의 `VERSION_LABEL_PLAN`을 확인하고 승인받는다. `create`는 버전 라벨 생성 여부다. `createInitialStatusLabel`이 `status:open`이면 최초 상태 라벨 생성도 승인 대상이다. `null`이면 그 라벨을 만들지 않는다. 같은 출력의 `VERSION_LABEL_APPROVAL` 값을 `register <plan.json> --approve-label-plan <값>`에 전달한다. 계획, 저장소, 라벨 생성 여부 또는 복구 대상이 바뀌면 새 미리보기와 승인이 필요하다. 원격 값을 확인한 직후 다른 컴퓨터가 변경하는 경쟁은 로컬 잠금으로 막지 못한다.

`register`는 이슈 생성 후 기존 이슈 본문을 자동으로 갱신하지 않는다. 아직 번호가 없을 때 생성된 후행 관계 토큰은 수동 치환이 필요하다. 명령은 보류된 이슈 URL과 각 `{{Pnn}}`에 대응하는 링크와 제목을 출력하고 exit 1을 반환한다. 다른 본문 편집을 보존하면서 원격 이슈의 선행·후행 섹션을 계획에 맞게 수정한 뒤 같은 계획과 저장소에서 새 미리보기와 승인을 거쳐 `register`를 다시 실행한다. 미등록 대상은 먼저 등록해야 한다. `UNREGISTERED`는 미등록 항목, `UNRESOLVED`는 본문 또는 관계 처리가 남은 등록 항목이다. 재개 시 선행·후행 섹션에 `{{`가 없어야 하며 각 목록과 링크가 계획에 정확히 맞아야 완료된다. 관계 섹션 밖의 템플릿 예시에 있는 `{{`는 허용한다. 그 밖의 본문 변경은 보존한다.

GitHub Relationships 연결이 실패한 항목은 `relationsPending`으로 별도 보류된다. 연결 재시도는 최초 생성 본문이 바뀌지 않았을 때만 수행한다. 먼저 관계 연결 실패 원인을 해결하고 `register`를 재실행한 다음 본문을 수동 치환한다. 이미 본문이 바뀌어 자동 연결이 차단되면 이 경로로는 자동 재개할 수 없다. 변경 내용을 보존하고 GitHub 관계와 등록 기록을 확인해 수동으로 조정해야 한다. 생성 결과가 불확실하면 검색된 번호를 보고 실제 이슈를 확인한 뒤 `resolve`로 해소할 때까지 재생성하지 않는다. 채택할 열린 이슈에 상태 라벨이 하나도 없으면 `resolve`는 원격 라벨을 쓰지 않고 기록도 확정하지 않은 채 멈춘다. GitHub 라벨 편집은 조건부가 아니어서 다른 작업자가 붙인 상태와 구분할 수 없기 때문이다. 다른 작업자가 상태를 정하지 않았다면 출력된 `gh issue edit <번호> --repo <저장소> --add-label status:open`으로 `status:open`을 붙인 뒤 다시 채택한다. 상태 라벨이 둘 이상이거나 알 수 없는 값이면 덮어쓰지 않고 채택을 거부한다.

이전 ledger의 최초 본문에 attribution이 있으면 현재 `issue-create`와 같은 `stripAttribution` 정리 규칙으로 생성되었다는 전제에서 복구한다. 원격 본문이 최초 본문과 정확히 같으면 최초 본문을 보존한다. 원격 본문 전체가 최초 본문을 정리한 결과와 정확히 같을 때만 정리된 본문을 ledger에 저장한다. 그 외에는 관계 연결을 중단한다. 원격 본문에는 정리 규칙을 적용해 비교하지 않는다. 로컬 잠금은 다른 컴퓨터나 GitHub 웹의 편집을 막지 못한다. 수동 편집 중에도 다른 사람이 본문을 바꿀 수 있으므로 저장 전에 최신 본문과 충돌 여부를 확인한다. 수동 저장의 동시 편집 보호는 GitHub 웹의 동작에 달려 있다.
