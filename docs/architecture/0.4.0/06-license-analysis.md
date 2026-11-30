# 06. License Analysis

SAMSARA 가 0.4.0 에서 다루는 외부 도구의 라이선스와, 각 도구를 어떤 방식으로 쓸 수 있는지 정리한다. 법률 자문이 아니라 공개 라이선스 원문을 읽고 정리한 엔지니어링 판단이다.

## 라이선스 목록

| 대상 | 버전 | 라이선스 | 근거 | SAMSARA 의 사용 방식 |
| --- | --- | --- | --- | --- |
| SAMSARA | 0.3.15 (`main` `58c9350`) | MIT | 저장소 `LICENSE` 첫 줄 "MIT License", `.claude-plugin/plugin.json` `"license": "MIT"`. GitHub `licenseInfo` API 는 빈 값을 돌려준다(2026-11-30 `gh repo view --json licenseInfo`) | - |
| Worktrunk | v0.83.0 | `MIT OR Apache-2.0` | `Cargo.toml` `license = "MIT OR Apache-2.0"`, 저장소에 `LICENSE-MIT` 와 `LICENSE-APACHE` 둘 다 있음. GitHub 메타데이터는 Apache-2.0 만 표시한다 | 별도 설치된 CLI 를 프로세스로 호출한다. 코드를 포함하거나 배포하지 않는다 |
| GitButler | release/0.23.5 | FSL-1.1-MIT (Functional Source License 1.1, MIT Future License) | 저장소 `LICENSE.md` | 공개 문서의 개념만 참고한다. 코드를 읽거나 복제하거나 호출하지 않는다 |
| herdr | 0.9.3 (이 기계에 설치된 버전) | `unknown` | 이번 분석에서 확인하지 않았다 | 별도 설치된 CLI 를 호출한다(`herdr-orch`, `issue-watch`). 코드를 포함하지 않는다 |
| GitHub CLI (`gh`) | 2.102.0 | MIT (cli/cli 저장소 기준, 이번에 원문을 다시 열지는 않음) | - | 외부 CLI 호출 |
| open-code-review (`ocr`) | v1.14.5 | `unknown` | 확인하지 않았다 | `issue-review` 가 외부 CLI 로 호출한다 |
| Ajv | 8.17.1 | MIT (npm 패키지 메타데이터 기준, 원문 미확인) | `tools/issue-ontology/package.json` | `tools/issue-ontology` 의 npm 의존성. 저장소에 vendoring 하지 않는다 |

## Worktrunk

`MIT OR Apache-2.0` 은 사용자가 둘 중 하나를 고르는 이중 라이선스다. 두 라이선스 모두 MIT 인 SAMSARA 와 충돌하지 않는다. SAMSARA 는 `wt` 바이너리를 별도 설치 전제로 호출만 하므로 저작권 고지 의무도 생기지 않는다. Worktrunk 코드를 SAMSARA 에 옮겨 오는 경우에만 고지 의무가 생긴다. 설계 5.4 의 "새 런타임을 필수 의존성으로 넣지 않는다" 와도 맞는다.

판정: 호출형 통합 가능.

## GitButler

FSL-1.1-MIT 의 요지는 다음과 같다(LICENSE.md 원문 기준).

- 각 버전은 공개일로부터 2년이 지나면 MIT 로 쓸 수 있다. 이 허락은 미리 주어져 있고 되돌릴 수 없다.
- 그 전에는 "Competing Use" 가 금지된다. Competing Use 는 소프트웨어를 다른 사람에게 상용 제품이나 서비스로 제공하는 경우 중 셋을 말한다. 이 소프트웨어를 대체하는 것, 공개 시점에 GitButler 가 이 소프트웨어로 제공하던 다른 제품·서비스를 대체하는 것, 같거나 실질적으로 비슷한 기능을 제공하는 것이다.
- 내부 사용, 비상업적 교육·연구, 라이선스를 지키는 고객에게 주는 전문 서비스는 허용된다.

SAMSARA 는 MIT 로 배포되는 Git 워크플로 도구다. GitButler 코드를 가져오면 그 부분은 2년이 지나기 전까지 FSL 조건을 따라야 하고, MIT 로 다시 배포할 수 없다. SAMSARA 의 operation log 나 conflict 분류가 "실질적으로 비슷한 기능" 으로 읽힐 여지도 있다(추정). 그래서 설계 6장 대로 다음을 지킨다.

- GitButler 소스 코드를 읽고 옮기는 작업을 하지 않는다. 공개 문서의 개념만 참고한다.
- GitButler 를 런타임 의존성으로 두지 않는다.
- 개념을 참고해 만든 기능은 Native Git 위에서 독립 구현하고, 해당 ADR(011 문서의 ADR-003)에 출처를 문서 URL 로만 남긴다.

판정: 개념 참고만 허용, 코드 사용 금지.

## 미확인 항목

herdr 와 ocr 의 라이선스는 `unknown` 이다. 둘 다 외부 CLI 호출이라 SAMSARA 의 MIT 배포에는 영향이 없을 것으로 추정한다. 다만 #195(필수 CLI 점검 hook)에서 이 도구들의 설치를 안내할 때는 라이선스를 확인해 문서에 적는다.
