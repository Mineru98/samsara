## 작업 요약

저장소 설정에 착수용·merge 용 세션의 도구, 모드, 모델, effort 와 공통 지시 파일을 저장할 수 있습니다. `herdr-orch`, `issue-create` 의 tab 착수, merge tab 이 이 값을 자동으로 적용합니다. `LAUNCH` 를 직접 주면 그 명령이 우선하고, 설정이 없으면 실행 명령은 전과 같습니다.

새 키는 `session.start.*`, `session.merge.*`(`runner`·`mode`·`model`·`effort`), `session.instructions` 입니다.

## 변경 전후

화면이 없는 CLI 라 가짜 herdr 로 같은 상황을 실행해 비교했습니다. 원본은 `.issue/621/evidence/before/launch.txt` 와 `.issue/621/evidence/after/launch.txt` 입니다.

| 상황 | 전 | 후 |
| --- | --- | --- |
| 설정 없음 | `cc --mode=dev --model=opus` | 같음 |
| `session.start` 설정 | 설정 무시 | `cc --mode=fe '--model=claude-opus-5-6[1m]' --effort=high` |
| `session.instructions` 설정 | 전달 안 됨 | `/issue-start #59` 뒤에 파일 경로가 한 번 붙음 |
| `LAUNCH` 직접 지정 | `LAUNCH` 명령 | 같음. 공통 지시는 붙음 |
| 공통 지시 파일이 없음, 저장소 밖, 밖을 가리키는 링크 | 알리지 않고 tab 생성 | tab 을 열지 않고 원인 출력, exit 1 |
| `model` 에 셸 명령을 넣음 | 설정 무시 | tab 을 열지 않고 `SETTINGS_INVALID`, exit 1 |
| `session.merge` 설정 | 모델 사다리 | 설정한 명령 하나(`RUNG=1/1`) |

## 동작 변화

- 저장소 설정에 `git.baseBranch` 나 `merge.noCi` 가 이미 있으면 `session.*` 가 없어도 첫 프롬프트 끝에 그 값이 붙습니다.
- `/issue-…` 와 `$issue-…` 의 첫 글자를 실행 도구에 맞춥니다.
- `merge.noCi=false` 면 cx merge 프롬프트에 CI 없음 안내를 붙이지 않습니다.

## 변경 파일

- `tools/shared/issue-settings.mjs`: `session` 스키마와 문자열 형식 검사. 복사본 9개와 capability bundle 3개는 생성기로 갱신
- `skills/herdr-orch/scripts/session-launch.mjs`: 실행 명령 조립, 인용, 공통 지시 파일 검사
- `skills/herdr-orch/scripts/start-tab.sh`, `merge-launch.sh`: 설정 적용
- `docs/configuration.md`, `README.md`, ADR-019, 스킬 references: 키와 우선순위

## 검증

- `start-tab.test.mjs`, `args.test.mjs`: 252개 통과
- `scripts/release-check.sh`: 테스트 실패 0. `platform-table` 만 실패했고, `docs/platforms.md` 의 측정 기록이 이전 코드 기준이라 나는 것으로 릴리즈 PR 에서 갱신합니다
- 코드 리뷰: critical 0, high 0, medium 0, low 2
- 실제 herdr 에서 설정한 모델로 tab 을 띄우는 확인은 하지 않았습니다

## 남은 이슈

- low: `git.baseBranch` 에 제어 문자가 들어 있어도 거르지 않고 첫 프롬프트에 넣습니다. 설정 파일을 손으로 잘못 고친 경우에만 생깁니다
- low: bare 저장소 폴더 자체에서 `session.instructions` 를 쓰면 git 오류가 그대로 나옵니다. 워크트리 안에서는 생기지 않습니다
- `session.*` 는 키마다 따로 합쳐지므로 `runner` 와 `model` 은 같은 파일에 적어야 합니다. 문서에 적었습니다
