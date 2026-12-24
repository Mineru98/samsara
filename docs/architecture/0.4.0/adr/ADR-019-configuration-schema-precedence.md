# ADR-019 Configuration Schema and Precedence

#194 의 `docs/architecture/0.4.0/11-adr.md` 와 같은 열 가지 항목을 쓴다. 이슈 #262(백로그 GIT-05, 설계 22장)의 결정이다.

- **Context**: v0.3.15 의 설정은 스크립트마다 필요한 키만 읽는다. 허용값과 기본값은 `issue-create.mjs`(`issue.createMode`), `issue-tracker.mjs`(`provider.type`), `issue-docs.mjs`(`docs.type`), `issue-merge.mjs`(`merge.autoProceed`), `check-cli.mjs`(`git.provider`)에 흩어져 있다. #204 가 쓰기를 lock·원자적 rename·중첩 병합으로 바꿨지만 값은 검사하지 않는다. `git.provider: "foo"` 나 `provider.jira.token` 이 그대로 저장된다. 사용자 설정과 저장소 설정을 함께 보는 해석 규칙은 기준 브랜치(`detectBase`)에만 있다.
- **Problem**: 0.4.0 이 노출하는 키의 스키마, 사용자·저장소 설정과 실행 중 override 의 우선순위, 보안·승인 정책 키의 보호, 미지 필드·legacy·secret 처리.
- **Considered Alternatives**:
  ① 설정 JSON 과 같은 모양의 스키마 트리 하나를 `tools/shared/issue-settings.mjs` 에 두고 쓰기 경로(`updateSettingsFile`)에서 검사한다.
  ② JSON Schema 파일과 검증기를 따로 둔다.
  ③ 키마다 getter 함수를 두고 각 getter 가 검사한다.
  정책 키는 ⓐ 일반 우선순위를 그대로 따른다, ⓑ override 를 막고 어느 파일이든 안전한 값이 있으면 그 값을 쓴다.
- **Decision**: ①과 ⓑ. `SETTINGS_SCHEMA` 의 끝 값(`Field`)은 형식, 허용값, 기본값(`fallback`), 정책(`policy.safe`)을 가진다. 하위 키를 검사하지 않는 곳(`platform`, `gh`, `cli`, `provider.jira`, `docs.confluence`, `issue.subagentModel`)은 `open` 이다. `null` 은 키를 비운 상태로 허용한다.

  | 키 | 값 | 기본값 | 정책 |
  | --- | --- | --- | --- |
  | `git.provider` | `native` \| `worktrunk` \| `auto` | `native` | |
  | `git.defaultBaseBranch`, `git.baseBranch` | 문자열 | 판별 순서 유지 | |
  | `worktree.layout` | `sibling` \| `children` | 없음(한 번 묻는다) | |
  | `merge.autoProceed` | boolean | `true` | 안전값 `false` |
  | `merge.noCi` | boolean | 없음(묻는다) | 안전값 `false` |
  | `git.worktrunk.hooksEnabled`, `git.worktrunk.autoSetup` | boolean | `false` | 안전값 `false`, `true` 는 사용자 설정에서만(#351) |
  | `merge.resolverRunner` | `codex` \| `claude` | 없음 | |
  | `session.start.*`, `session.merge.*` (`runner`·`mode`·`model`·`effort`) | `runner` 는 `cc` \| `cx`, 나머지는 셸에 안전한 허용 형식 | 없음(기존 실행 명령, #621) | |
  | `session.instructions` | 저장소 안 상대 경로 | 없음 | 저장소 설정에서만 읽는다(#621) |
  | `issue.createMode` | `issue-first` \| `direct` | `issue-first` | |
  | `flow.until` | `pr` \| `merge` | 없음(단계마다 묻는다) | 저장소 설정에서만. `release` 는 `--until` 옵션으로만(#618) |
  | `release.commands`, `release.skills` | 보이지 않는 문자가 없는 문자열 배열 | 없음 | 저장소 설정에서만. 내용의 해시를 확인받은 뒤에만 실행한다(#620) |
  | `provider.type` | `github` \| `jira` | `github` | |
  | `docs.type` | `none` \| `confluence` | `none` | |

  gh-setup 이 쓰는 `version`, `runtime`, `platform`, `terminals`, `downloaders`, `packageManagers`, `gh`, check-cli 의 `cli`, 기록용 `decidedAt`·`detectedAt`·`updatedAt`·`schemaVersion` 도 스키마에 있다.

  우선순위는 `resolveSetting(key, { root, override })`(`issue-common.mjs`) 하나로 정한다. 명시적 override → 저장소 설정(일반 저장소는 `<주 체크아웃>/.issue/settings.json`, bare 저장소는 `<git-common-dir>/samsara/settings.json`) → 사용자 설정(`~/.issue/settings.json`, 없으면 `~/.issue-plugin/settings.json`) → `fallback`. 결과는 `{ value, source, file }` 이다. 정책 키는 override 가 안전값이 아니면 `SETTINGS_POLICY_OVERRIDE` 로 멈추고, 저장소·사용자 중 한 곳이라도 안전값이면 우선순위와 무관하게 안전값이다. `policy.userOnly` 를 단 키(`git.worktrunk.hooksEnabled`·`git.worktrunk.autoSetup`)는 안전하지 않은 값을 사용자 설정에서만 받는다. 저장소 설정은 커밋으로 들어오므로 그 키를 켜지 못한다(#351). `merge.noCi` 는 저장소의 CI 유무라 저장소 설정이 정본이므로 달지 않는다. `merge.autoProceed` 를 이 함수로 읽고, 읽지 못하면 안전값 `false` 로 보고 경고한다. merge 결과 기록 중에 멈추지 않게 하기 위해서다. `git.provider` 는 Provider 선택(#210)과 세션 시작 점검(`check-cli.mjs`)이 이 함수로 읽는다. #304 부터 `issue.createMode`, `provider.type`, `docs.type`(접속 설정 `provider.github`·`provider.jira`·`docs.confluence` 는 사용자 설정), `worktree.layout`(`--layout` 이 override), `merge.resolverRunner` 도 이 함수로 읽고, 허용값·기본값은 스키마에만 둔다. 허용되지 않는 값은 키마다 다르게 다룬다. `provider.type` 은 `SettingsError` 로 멈춘다(다른 트래커에 쓰지 않는다). `docs.type` 은 게시 경고로 돌린다(다른 게시 실패처럼 커밋을 막지 않는다). `issue.createMode` 는 경고 뒤 `issue-first`, `worktree.layout` 은 미결정으로 다시 묻고, `merge.resolverRunner` 는 경고 뒤 미설정처럼 설치 상태로 정하며, `git.provider`(check-cli)는 `native` 로 보고 점검을 계속한다. `merge.autoProceed` 는 `SettingsError` 와 파일 읽기 오류 모두 `false` 다. `merge.noCi` 는 정책 키로 표시해 두었지만 v0.3.x 계약(02 인벤토리)대로 `readNoCi` 가 저장소 설정에서만 읽는다. 기준 브랜치는 `detectBase` 의 기존 순서(`--base` → `git.baseBranch` → 원격 판별 → `git.defaultBaseBranch`)를 유지하고 이 함수로 읽지 않는다.

  쓰기는 이번 쓰기가 새로 만든 오류만 막는다. 경로와 값이 모두 같아야 기존 오류로 본다. 허용되지 않는 값은 `SETTINGS_INVALID`, credential 은 `SETTINGS_SECRET` 이고 둘 다 파일을 바꾸지 않는다. credential 은 키 이름 끝이 `token`·`password`·`secret`·`apiKey`·`credential(s)`·`privateKey` 인 문자열과 GitHub 토큰 형태(`ghp_`, `github_pat_` 등) 값이다. credential 이름의 키는 숫자·배열·객체 값도 거부하고(boolean 은 허용), 배열 안의 원소와 객체도 같은 규칙으로 본다. 환경변수 이름 `tokenEnv` 는 허용한다. 읽을 때는 `resolveSetting` 이 그 키의 값을 검사해 파일 경로와 함께 `SETTINGS_INVALID` 를 낸다. 미지 필드는 보존하고, 쓰기가 새로 만들었을 때 stderr 에 경고 한 줄을 낸다.
- **Rationale**: ②는 JSON Schema 해석기를 배포물에 넣어야 한다(ADR-018 이 같은 이유로 `ajv` 를 뺐다). ③은 지금처럼 키마다 검사가 흩어진다. 스키마 트리는 설정 파일 모양 그대로라 읽기 쉽고, 쓰기 경로가 하나(`updateSettingsFile`)라서 issue-* 와 gh-setup 의 node 쓰기가 모두 같은 검사를 받는다. 기존 오류를 막지 않는 이유는 손으로 넣은 `worktree.layout: "nested"` 같은 값 때문에 check-cli 의 `cli` 기록까지 멈추면 안 되기 때문이다. ⓐ는 저장소 설정이나 실행 플래그 하나로 사용자가 끈 승인을 다시 켤 수 있어 22.4 의 "우회하지 않는다"를 어긴다.
- **Trade-offs**: 새 키를 노출하려면 스키마에 먼저 넣어야 한다. 넣지 않으면 경고가 나오고 `resolveSetting` 은 그 키를 읽지 못한다. `merge.autoProceed` 를 저장소 설정에서도 읽게 됐다. `merge.noCi` 는 저장소 설정에서만 읽는 기존 계약을 유지한다. #304 로 `provider.type`·`docs.type` 의 잘못된 값이 조용한 `github`·`none` 폴백 대신 멈춤·경고가 됐다.
- **Risks**: 파이썬(`gh_env.py`)·sh·ps1 폴백 쓰기는 이 검사를 거치지 않는다(#302 범위). credential 판별은 이름과 GitHub 토큰 형태만 본다. 다른 형태의 비밀값을 일반 키에 넣으면 막지 못한다.
- **Compatibility Impact**: 낮음. 0.3.15 형식 사용자 설정과 일반 저장소 설정, 사용자 설정의 legacy 경로가 이관 없이 읽힌다. bare 저장소의 기존 워크트리별 `.issue/settings.json` 은 자동 이관하지 않는다. `schemaVersion` 은 1 그대로다. 달라지는 것은 잘못된 값·credential 쓰기가 실패하는 것과, `merge.autoProceed` 에 문자열처럼 잘못된 값이 있으면 issue-merge 가 조용히 `true` 로 보지 않고 경고와 함께 `false`(매번 묻기)로 보는 것이다.
- **Validation Method**: `tools/shared/issue-settings.test.mjs`. 잘못된 값 거부와 파일 보존, 기존 잘못된 값이 다른 키 기록을 막지 않음, 미지 필드 보존과 경고, credential 거부, 0.3.15 형식·legacy 경로 읽기, override → 저장소 → 사용자 → 기본값, 정책 키 override 거부와 안전값 우선을 본다.
- **Status**: accepted (#262).
