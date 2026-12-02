## 작업 요약

0.4.0 릴리즈 직전 정리입니다. 목표는 0.3.x 사용자가 README·스킬 문서·migration 가이드만 보고 0.4.0 동작을 정확히 아는 것입니다. #377 뒤 main 에 들어온 #379~#399(QA cycle 3~8)가 바꾼 동작 중 문서에 없던 것을 구현된 범위만 적었습니다.

- `docs/migration-0.4.0.md` `설정 저장 방식`. 새 설정 폴더 0700·파일 0600 은 macOS·Linux 에서 gh-setup 의 node·python·sh·ps1 네 구현이 같다고 적었습니다. Windows 는 권한을 바꾸지 않는다고 적었습니다. 깨진 설정에서 node·python 모두 `SETTINGS_CORRUPT` 한 줄로 멈추는 세 조건도 적었습니다.
- `docs/migration-0.4.0.md` `명령줄 사용법 오류`(새 문단). `--help` 는 작업 없이 exit 0 입니다. 사용법 오류는 `✗` 한 줄·빈 줄·사용법·exit 2 입니다. 값 옵션 뒤의 옵션과 빈 문자열은 값으로 받지 않습니다. 받은 값의 토큰은 `[REDACTED]` 로 가립니다. 예외 세 가지(`issue-start.mjs phase --help`·`agent-launch --help` 의 exit 2, `issue-review.mjs --reason`)도 적었고, 정본은 `19-error-code-map.md` `CLI 출력 규칙` 으로 링크했습니다.
- `skills/gh-setup/SKILL.md`·`references/settings.md`. 폴백의 `install`·`config` 동작, 네 구현 공통 모르는 서브커맨드 exit 2, 권한, `SETTINGS_CORRUPT` 를 적었습니다.
- `README.md`. 플랫폼 표 저장소 검사 행을 최종 문서 커밋 `8ce4f67` 에서 `platform-table.mjs` 로 다시 쟀습니다.

QA cycle 8 M02(README 1205 통과·skip 10)는 #399 가 이미 1203·skip 12 로 고쳤습니다. 이번 측정 수치도 같습니다.

## 완료 기준

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| README 와 관련 스킬 문서가 0.4.0 동작과 일치한다 | 충족 | 문서에 적은 동작 24개를 실제 실행해 모두 PASS(`after/qa-cycle8/behavior.txt`). 읽기 전용 에이전트가 새 문장 14개를 코드와 대조해 거짓 1·부분 5를 찾았고 `8ce4f67` 에서 모두 고쳤다 |
| README 플랫폼 표의 테스트 수·기준 SHA 가 대상 SHA 실측과 같다 | 충족 | 기준 커밋 `8ce4f67`(main `caa474c` 위), 코드 트리 `cf43236c7d8a`. 64개 파일 1215건 중 1203 통과, 실패 0, skip 12(wt 없음 10, pwsh 없음 2). `platform-table --check` exit 0 |
| `doc-claims.mjs` 어긋남 0 | 충족 | before 562개·after 567개 대조, 어긋남 0(`after/qa-cycle8/doc-claims.txt`) |
| 전체 회귀 실패 0, check-shared·bundle --check·platform-table --check 통과 | 충족 | 네 명령 모두 exit 0(`after/qa-cycle8/checks.txt`) |
| 플랫폼별 확인 결과는 실제 실행한 것만(T40) | 충족 | 이번에 실행한 것은 Linux aarch64 뿐이다. 아래 `BLOCKED` 참고. README 의 Grok·Claude Code·Codex 행은 앞선 회차의 실측이며 이번에 바꾸지 않았다 |
| 독립 QA(fe-qa) 재검증 | 이 세션 범위 밖 | 오케스트레이터가 확인 |

## 변경 전후

| 항목 | before (origin/main `caa474c`) | after (`4debc87`) |
| --- | --- | --- |
| 문서의 0700·`SETTINGS_CORRUPT`·폴백 모르는 명령·CLI 출력 규칙 언급 | 0곳(`before/qa-cycle8/doc-grep.txt`) | migration·gh-setup 문서에 있음(`after/qa-cycle8/doc-grep.txt`) |
| 실제 동작 확인 스크립트 | 24 PASS | 24 PASS(코드 변경 없음, 결과 동일) |
| 0.3.15 대비 값 옵션 처리 | `fetch 1 --repo --offline`, `--repo ''` 가 파싱을 지나 인증 오류 exit 4 | 같은 호출이 `✗ --repo 에 값이 필요하다` exit 2(`after/qa-cycle8/v0315-compare.txt`) |
| doc-claims | 562개, 어긋남 0 | 567개, 어긋남 0 |

동작 확인은 `qa-cycle8-behavior.sh` 로 했습니다. 임시 `HOME` 과 가짜 `gh` 를 썼고, sh 폴백은 node·python 이 없는 PATH 로 돌렸습니다. 실제 `~/.issue` 는 건드리지 않았습니다.

## 변경 파일

- `docs/migration-0.4.0.md`. `설정 저장 방식` 보강, `명령줄 사용법 오류` 문단 추가.
- `skills/gh-setup/SKILL.md`. 런타임 라우팅에 폴백 동작과 exit 2 한 줄.
- `skills/gh-setup/references/settings.md`. `주의` 에 `SETTINGS_CORRUPT` 조건과 권한.
- `README.md`. 저장소 검사 행 재측정.

## 검증

- 리뷰. ocr 은 `.md` 를 리뷰 대상에서 빼서(`unsupported_ext`) 건너뜀으로 기록했습니다. 대신 구현과 분리된 읽기 전용 에이전트가 새 문장을 코드와 대조했습니다. ps1 의 Windows 권한, `phase`·`agent-launch` 의 `--help` exit 2, `--reason` 예외, python 의 빈 값 문구 차이를 찾았고, 앞의 둘은 직접 실행해 확인한 뒤 고쳤습니다.
- 전체 회귀. `platform-table.mjs` 측정 두 번(`1afe611`, `8ce4f67`) 모두 1215건 중 1203 통과, 실패 0.
- `check-shared.sh`, `build-phase-capability-bundle.mjs --check`, `platform-table.mjs --check` exit 0.

## BLOCKED

이 기계(Linux aarch64)에 없어 실행하지 못했습니다. 통과로 세지 않았습니다.

- macOS, Windows. 문서의 Windows 권한 문장은 `gh-env.ps1:70-74` 코드로만 확인했습니다.
- pwsh. `gh-env.ps1` 의 0700·0600, 모르는 명령 exit 2 는 코드로만 확인했습니다. 회귀의 pwsh 테스트 2건은 skip 입니다.
- Worktrunk(`wt`). 회귀 10건 skip.
- Grok. 이번 회차에 다시 실행하지 않았습니다. README Grok 행은 앞선 회차 실측입니다.

## 남은 이슈

- `issue-start.mjs phase --help`·`agent-launch --help` 가 CLI 출력 규칙과 달리 exit 2 입니다. 0.4.1 후속 [#400](https://github.com/Mineru98/samsara/issues/400) 으로 등록했습니다. 고치면 migration 가이드의 예외 문장을 지웁니다.
