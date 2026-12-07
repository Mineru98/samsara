# 계획 초안 형식

`.issue/plan/<plan-id>/plan.json`과 같은 폴더 아래 각 이슈의 UTF-8 Markdown 본문을 둔다. 계획은 등록 전 초안이지 의존 관계의 정본이 아니다. 경로는 `plan.json` 기준 상대 경로이며 계획 폴더 밖이나 심볼릭 링크를 통한 탈출은 허용하지 않는다.

```json
{
  "version": "version:0.4.5",
  "sources": ["docs/design.md"],
  "trackingIssue": false,
  "milestones": [
    {"name": "기반", "description": "기반 구현", "order": 1},
    {"name": "확장", "description": "기능 확장", "order": 2}
  ],
  "issues": [
    {"key": "P01", "title": "[Plugin] 기반 구현", "type": "enhancement", "milestone": "기반", "predecessors": [], "body": "P01.md"},
    {"key": "P02", "title": "[Plugin] 기능 확장", "type": "enhancement", "milestone": "확장", "predecessors": ["{{P01}}"], "body": "P02.md"}
  ]
}
```

`sources`와 `trackingIssue`는 선택 사항이다. `key`는 영문 대문자로 시작하고 대문자·숫자·밑줄·하이픈만 쓰는 문자열이다. 마일스톤 순서는 중복 없는 양의 정수다. 성격 라벨은 `status:`가 아닌 라벨이다. 본문에서 선행과 후행을 참조할 때도 `{{P01}}` 형태를 쓰며, 숫자 이슈 참조 `#123`은 쓰지 않는다. 본문 선행·후행 섹션은 각각 열 0의 `## 선행 이슈`, `## 후행 이슈` 제목을 쓰고, 각 key 토큰에 `-` 또는 `*` 목록 기호를 붙인다. 본문 어디에든 나타나는 각 key 토큰은 해당 방향의 관계로 하위 파서가 실제 읽을 수 있어야 한다. 코드 펜스·주석·인용·일반 본문이나 지원하지 않는 제목·목록에 둔 토큰과 중복 섹션에서 누락되는 토큰도 거부한다. 계획에 정의된 key가 토큰 밖에 독립된 단어로 나타나면 관계 여부를 안전하게 구별할 수 없으므로 일반 문장·코드·주석에서도 거부한다. 이 규칙에서 일반 URL 내부는 제외하지만 이슈 경로(`/issues/`)와 선후 관계 문구가 붙은 URL은 제외하지 않는다. 따라서 관계가 아닌 일반 문구와 일반 URL은 쓸 수 있으나, 우연히 계획 key와 같은 단어를 쓴 문구는 다른 표현으로 바꾼다. 선후 관계를 맨 key나 이슈 URL 등 다른 형태로 쓰지 않는다. 선행 토큰과 `predecessors`는 순서와 무관하게 일치해야 한다. 선행이 없으면 섹션을 생략하거나 `없음`으로 쓴다. `<설명>`, `<issue title>`, `{{임의 자리표시자}}`, `TODO`, `TBD`, `FIXME`는 완성된 내용으로 바꾼다. `<issue title>`은 HTML처럼 보이더라도 자리표시자다. 그 외 HTML 태그와 URL은 자리표시자 검사의 예외다.

`lint`는 줄마다 `KEY=JSON값`을 출력한다. `ERROR`는 모든 위반, `WAVE`는 위상 순서에 따른 1 기반 wave, `SUGGESTION`은 선행 마일스톤보다 이른 후행을 앞으로 옮기는 재배정안이다. 재배정은 연쇄 의존 관계에도 적용할 수 있도록 계산하며 자동 적용하지 않는다. 순환, 미해결 key, 본문을 읽을 수 없거나 본문 선행과 `predecessors`가 일치하지 않으면 wave를 계산하지 않는다. 재배정안은 확인된 관계만 반영하므로 다른 오류를 해결한 뒤 다시 검사해야 한다. 결과는 `RESULT="valid"` 또는 `RESULT="invalid"`이고 위반은 exit 2다.
