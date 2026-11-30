# ADR-018 Ontology Guard Fail-closed and Dependency-free Validator

#194 의 `docs/architecture/0.4.0/11-adr.md` 와 같은 열 가지 항목을 쓴다. 이슈 #261(Risk R-01, R-12)의 결정이다.

- **Context**: 착수(`issue-start fetch`), 생성(`issue-create`), PR 직전(`issue-end ontology-guard`, `issue-end.pr` phase), merge(`issue-merge merge`)는 `skills/*/scripts/issue-ontology.mjs` 의 `gateAction` 으로 ontology guard 를 건다. v0.3.15 의 `gateAction` 은 검증기를 못 쓰면 `ok: true, skipped: true` 를 돌려줬다. 검증기는 `tools/issue-ontology/validate.mjs` 가 `ajv` 로 만들었고, 마켓플레이스 설치본(플러그인 캐시)과 새 워크트리에는 `node_modules` 가 없다. 게다가 island 를 `process.cwd()` 기준으로 찾아서, 사용자 저장소에서 실행하면 `ajv` 이전에 island 자체를 찾지 못했다. 설치본에서는 증거 완결성, 열린 이슈, 선행 이슈 완료 조건이 한 번도 검사되지 않았다.
- **Problem**: 검증기를 쓸 수 없을 때 guard 가 무엇을 돌려줄지, 그리고 설치본에서 검증기가 실제로 돌게 하려면 무엇을 배포할지.
- **Considered Alternatives**:
  ① fail-closed. 검증기나 island 를 못 쓰면 `ok: false`.
  ② skip 노출. `ok: true` 를 유지하되 skip 사실을 사람이 읽는 출력과 phase `observedFacts` 에 싣고 자동 진행 조건에서 뺀다.
  ③ `ajv` 를 플러그인에 함께 배포(`node_modules` 커밋 또는 번들 파일).
  ④ `ajv` 를 없애고, 네 action 스키마가 쓰는 키워드만 해석하는 검증기를 `validate.mjs` 에 둔다.
- **Decision**: ①과 ④. island 는 스크립트 위치 기준(`<plugin>/skills/<skill>/scripts/../../../tools/issue-ontology`)으로 찾고, `ISSUE_ONTOLOGY_ROOT` 덮어쓰기는 유지한다. 검증기가 모르는 키워드(`type`, `const`, `required`, `properties`, `additionalProperties: false`, `allOf`, `if`/`then` 과 주석 키워드 밖)를 만나면 스키마 오류로 보고 guard 를 막는다.
- **Rationale**: ②는 `ok` 하나만 보는 호출부 다섯 곳을 모두 바꿔야 하고, 하나라도 놓치면 그대로 통과한다. 보안 경계에서는 기본값이 막힘이어야 한다. ③은 `ajv` 와 의존 4종을 배포물에 넣거나 빌드 단계를 새로 만들어야 하고, 새 워크트리에서는 여전히 `npm ci` 가 필요하다. ④는 설치 단계를 없애서 플러그인 캐시, 새 워크트리, Codex·Grok 설치본이 같은 파일로 같은 검사를 한다. 스키마 네 개는 위 키워드만 쓰므로 해석기는 백 줄 안쪽이다. cwd 기준 탐색은 samsara 저장소 안에서만 우연히 맞았기 때문에 지웠다.
- **Trade-offs**: JSON Schema 의 다른 키워드를 스키마에 쓰려면 `validate.mjs` 에 해석을 먼저 추가해야 한다. 추가하지 않으면 guard 가 막히므로 조용히 무시되지는 않는다. 스킬 폴더만 따로 복사한 설치(플러그인 루트 없이 `~/.claude/skills/issue-start` 만 있는 경우)는 island 가 없으므로 guard 가 막는다. 그런 설치는 `ISSUE_ONTOLOGY_ROOT` 로 `tools/issue-ontology` 를 가리켜야 한다.
- **Risks**: 해석기가 Ajv 와 다른 판정을 낼 수 있다. 네 스키마의 통과·실패 사례를 테스트로 고정했다. `issue-end ontology-guard --skip-ok` 와 `ONTOLOGY_SKIPPED=1` 출력이 사라졌다. 저장소 안의 호출부는 이 플래그를 쓰지 않는다.
- **Compatibility Impact**: 검증기를 못 쓰던 환경(설치본 전체)에서 guard 가 처음으로 실제 판정을 한다. 닫힌 이슈 착수, 선행 이슈 미완료 착수, 증거 없는 PR·merge 가 이제 exit 2 로 멈춘다. 설치 단계(`npm ci`)는 필요 없어졌다. `tools/issue-ontology/package.json` 은 버전 소스로만 남는다.
- **Validation Method**: `tools/issue-ontology/ontology.test.mjs`. git 이 추적하는 `skills/`·`tools/` 만 복사한 플러그인 캐시 형태 사본에서 `ajv` 를 resolve 할 수 없음을 확인한 뒤, 무관한 cwd 에서 start·merge guard 가 위반 사실에 `ok: false`, 정상 사실에 `ok: true` 를 내는지 본다. island 가 없을 때와 스키마에 모르는 키워드가 있을 때 `ok: false` 인지 본다. `issue-end ontology-guard` 가 island 없이 exit 2 인지 본다.
- **Status**: accepted (#261).
