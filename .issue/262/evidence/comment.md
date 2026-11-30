## 작업 요약

설정 파일(`~/.issue/settings.json`, `<주 체크아웃>/.issue/settings.json`)에 스키마 하나와 우선순위 규칙 하나를 두었습니다. 허용되지 않는 값과 credential 은 쓰기 단계에서 거부하고 파일을 그대로 둡니다. 모르는 키는 남기고 경고합니다. `merge.autoProceed` 는 override → 저장소 → 사용자 → 기본값 규칙으로 읽고, 승인 정책 키라 느슨한 쪽으로 바꿀 수 없습니다.

## 완료 기준 검사 (전후)

같은 검사 스크립트(`.issue/262/evidence/probe-settings.mjs`)를 임시 HOME·저장소에서 돌렸습니다.

| 완료 기준 | 전 (6b21120) | 후 (b7b0820) |
| --- | --- | --- |
| 잘못된 값 `git.provider: "foo"` 거부, 기존 값 유지 | FAIL 그대로 저장됨 | **PASS** `SETTINGS_INVALID`, 저장값 `native` |
| 미지 필드 보존과 경고 | FAIL 보존만, 경고 없음 | **PASS** 보존 + 경고 한 줄 |
| 0.3.15 사용자·저장소 설정과 legacy 경로 읽기 | FAIL 읽히지만 스키마 없음 | **PASS** 오류·미지 필드 0건 |
| override > 저장소 > 사용자 > 기본값 | FAIL 해석 함수 없음 | **PASS** `default:native → user:auto → repo:worktrunk → override:native` |
| 승인 정책 키는 override 로 끌 수 없음 | FAIL 해석 함수 없음 | **PASS** `SETTINGS_POLICY_OVERRIDE` |
| credential 미기록 | FAIL `provider.jira.token` 저장됨 | **PASS** `SETTINGS_SECRET`, 파일에 남지 않음 |
| 합계 | **0/6** | **6/6** |

원본은 `.issue/262/evidence/before/probe.txt`, `.issue/262/evidence/after/probe.txt` 입니다. 실제 사용 중인 `~/.issue/settings.json`(0.3.15)과 이 저장소의 `.issue/settings.json` 도 스키마 오류·미지 필드 0건으로 읽혔습니다.

스키마와 우선순위 문서는 `docs/architecture/0.4.0/adr/ADR-019-configuration-schema-precedence.md`(ADR-019) 와 README `### 설정 파일` 절에 있습니다.

## 변경 파일

- `tools/shared/issue-settings.mjs` — `SETTINGS_SCHEMA`, `checkSettings`, `resolveSettingValue`. `updateSettingsFile` 이 이번 쓰기가 만든 오류만 거부한다
- `tools/shared/issue-common.mjs` — `resolveSetting(key, { root, override })` 가 저장소·사용자 파일을 읽어 넘긴다
- `skills/issue-merge/scripts/issue-merge.mjs` — `autoProceed()` 를 `resolveSetting` 으로 읽고, 읽지 못하면 `false`(매번 묻기)로 본다
- `tools/shared/issue-settings.test.mjs` — 완료 기준별 테스트 9건 추가
- `README.md`, `docs/architecture/0.4.0/adr/ADR-019-configuration-schema-precedence.md` — 사용자 문서와 ADR
- `skills/*/scripts/issue-{settings,common}.mjs`, `skills/*/contracts/issue-phase-capability-bundle-v1.json` — 빌드로 다시 만든 사본

## 검증

- `node --test` 전체 499건 통과 (`.issue/262/evidence/after/tests.txt`)
- `node scripts/build-shared-modules.mjs --check` 44개 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` 통과
- 코드 리뷰(issue-review) 4회. 1~3회의 medium 지적(같은 자리 값 교체 우회, 배열·객체 속 credential, autoProceed 예외, 문서 불일치)을 고쳤고 최종 critical 0 / high 0 / medium 0 / low 3

## 남은 이슈

- `issue.createMode`, `provider.type`, `docs.type`, `worktree.layout`, `merge.resolverRunner` 는 쓰기 검사만 받고 각자의 기존 폴백으로 읽습니다. `check-cli.mjs` 의 `git.provider` 도 사용자 설정만 봅니다. `git.provider` 는 #210 Provider 선택이 `resolveSetting` 으로 읽습니다.
- `merge.noCi` 는 기존 계약대로 저장소 설정에서만 읽습니다.
- low: `autoProceed()` 는 `SettingsError` 가 아닌 읽기 오류(권한 등)는 그대로 던집니다. issue-merge 의 `false` 폴백 경로를 직접 덮는 테스트가 없습니다.
- python·sh·ps1 폴백 쓰기는 이 검사를 거치지 않습니다(#302 범위).
