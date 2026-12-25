# 설정 상세

자주 쓰는 키는 [README 의 설정](../README.md#설정)에 있습니다. 전체 스키마와 결정 근거는 [ADR-019](architecture/0.4.0/adr/ADR-019-configuration-schema-precedence.md) 에 있습니다.

## 설정 파일

설정은 사용자 파일 하나와 저장소 파일 하나에 둡니다. 두 파일은 같은 키 구조를 씁니다. 플러그인은 바꾼 키만 병합해 원자적으로 저장합니다.

| 파일 | 범위 | 주로 담는 키 |
| --- | --- | --- |
| `~/.issue/settings.json` | 이 컴퓨터의 사용자 설정 | `worktree.layout`, `git.defaultBaseBranch`, `git.provider`, `merge.autoProceed`, `merge.resolverRunner`, `issue.createMode`, `provider.*`, `docs.*`, gh-setup 의 `platform`·`gh` 등, `cli` |
| `<주 체크아웃>/.issue/settings.json` | 일반 저장소의 공유 설정(git 무시 대상) | `git.baseBranch`, `merge.noCi`, `flow.until`, `release.*`, `session.*`, 저장소에서만 바꿀 키 |
| `<git-common-dir>/samsara/settings.json` | bare 저장소의 공유 설정 | 위 저장소 설정과 같은 키 |

0.3.x 에서 쓰던 사용자 설정과 일반 저장소 설정은 그대로 읽힙니다. 새 경로가 없고 예전 사용자 설정 `~/.issue-plugin/settings.json` 만 있으면 새 경로로 한 번 복사하고 그 사실을 알립니다. 예전 파일은 지우지 않습니다. bare 저장소의 기존 워크트리별 `.issue/settings.json` 은 자동으로 이관하지 않습니다.

설정을 쓸 때마다 `schemaVersion` 과 `updatedAt` 을 다시 적습니다.

## 값을 정하는 순서

키 하나는 다음 순서로 정해집니다.

1. 실행할 때 넘긴 명시적 값
2. 저장소 설정
3. 사용자 설정
4. 안전한 기본값

`worktree.layout`(`--layout`), `git.provider`(세션 시작 CLI 점검 포함), `merge.autoProceed`, `merge.resolverRunner`, `issue.createMode`, `provider.type`, `docs.type`, `session.start.*`, `session.merge.*` 를 이 규칙으로 읽습니다. `provider.jira` 와 `docs.confluence` 같은 접속 설정은 사용자 설정에서 읽습니다. 기준 브랜치는 따로 정한 순서(`--base` → `git.baseBranch` → 원격 판별 → `git.defaultBaseBranch`)를 씁니다.

`git.worktrunk.autoSetup` 과 `git.worktrunk.hooksEnabled` 의 `true` 는 사용자 설정에서만 받습니다. 저장소 설정은 끄는 값만 반영합니다.

## 하위 세션 실행 설정

`herdr-orch`, `issue-create` 의 tab 착수, merge tab 이 새 세션을 띄울 때 쓰는 값입니다. 저장소 설정에 한 번 적으면 새 tab 과 다시 연 tab 에 똑같이 적용됩니다.

```json
{
  "session": {
    "start": { "runner": "cc", "mode": "dev", "model": "opus", "effort": "medium" },
    "merge": { "runner": "cc", "mode": "dev", "model": "opus", "effort": "high" },
    "instructions": "docs/agent-rules.md"
  }
}
```

| 키 | 값 | 비워 두면 |
| --- | --- | --- |
| `session.start.runner`, `session.merge.runner` | `cc` 또는 `cx` | `cc`. Codex 오케스트레이터(`ORCH=codex`)면 `cx` |
| `session.start.mode`, `session.merge.mode` | 영문·숫자·`-`·`_` | `dev`. merge 의 `cx` 는 모드 없이 실행 |
| `session.start.model`, `session.merge.model` | 모델 이름이나 별칭. `claude-opus-5-6[1m]` 같은 형태도 됩니다 | `cc` 는 `opus`, `cx` 는 `gpt-6.1-terra` |
| `session.start.effort`, `session.merge.effort` | `low`, `medium`, `high`, `xhigh`, `max` | 착수용 `cc` 는 지정하지 않음, 나머지는 `high` |
| `session.instructions` | 저장소 루트 기준 상대 경로 | 붙이지 않음 |

실행 명령은 `LAUNCH` 로 직접 넘긴 명령, 저장소 설정, 사용자 설정, 기본값 순서로 정합니다. 이번에만 다른 모델을 쓰라는 지시는 `LAUNCH` 로 전달합니다. 네 키는 하나씩 따로 정해집니다. 사용자 설정의 `model` 이 저장소 설정의 `runner` 와 섞이지 않도록, `runner` 나 `model` 을 적을 때는 둘을 같은 파일에 함께 적으세요. 한 역할의 키를 모두 비우면 그 역할은 설정이 생기기 전과 같은 명령으로 뜹니다.

`session.merge` 를 적으면 merge tab 은 사용량에 따른 모델 사다리 대신 그 명령 하나만 씁니다. 그 세션이 실패하면 다음 모델로 올리지 않고 사용자에게 묻습니다.

`session.instructions` 는 모든 하위 세션이 따를 공통 지시 파일입니다. 첫 프롬프트 끝에 파일 경로를 한 번 붙이고, `LAUNCH` 를 직접 넘겨도 붙입니다. 파일은 주 체크아웃(bare 저장소는 현재 워크트리)에서 찾습니다. 파일이 없거나, 절대 경로이거나, 저장소 밖이거나, 심볼릭 링크가 밖을 가리키면 tab 을 열기 전에 원인을 알리고 멈춥니다. 이 키는 저장소 설정에서만 읽습니다.

`.issue/settings.json` 은 git 무시 대상이라 다른 장비와 공유되지 않습니다. 공통 지시 파일은 저장소에 커밋해 공유할 수 있습니다. 배포 방법처럼 저장소마다 다른 규칙도 이 파일에 적습니다.

저장소 설정에 `git.baseBranch` 나 `merge.noCi` 가 있으면 그 값도 첫 프롬프트에 함께 적습니다.

## 다른 GitHub 저장소의 이슈 사용

`~/.issue/settings.json`의 `provider.github.trustedIssueRepos`에 코드 저장소별로 신뢰할 이슈 저장소 하나를 적습니다. 이 설정은 `gh`가 조회할 저장소를 바꾸지 않습니다. `provider.github.repo`나 `gh repo set-default`로 조회 대상을 별도로 정하세요.

```json
{
  "provider": {
    "github": {
      "trustedIssueRepos": {
        "github.com/team/fork": "github.com/team/upstream",
        "ssh://github-work/Team/Fork": "github.com/team/upstream"
      }
    }
  }
}
```

키는 origin의 식별자입니다. `git@github-work:Team/Fork.git`의 호스트는 `github-work` 그대로이며 SSH 설정으로 다른 호스트를 추론하지 않습니다. `github.com`은 경로까지 소문자로 적습니다. 다른 호스트는 전송 방식, 포트와 경로 대소문자를 보존합니다. 예를 들어 자체 호스팅 이슈 저장소 값은 `https://git.example:8443/Team/Upstream`입니다.

저장소 설정과 일회성 `--repo`는 연결을 바꾸지 않습니다. 연결을 바꾸거나 삭제하면 이전 대상의 판정으로 편집할 수 없습니다. 새 대상에 대해 `gate`를 다시 실행하세요.

## GitHub 이슈 상태

진행 상태 라벨을 옮기면 GitHub 이슈 상태도 맞춥니다. 그래서 착수한 이슈가 이슈 목록의 Active 에 나옵니다. 설정 키는 없습니다.

| 라벨 | GitHub 이슈 상태 |
| --- | --- |
| `status:plan` | Todo |
| `status:in-process` | In progress |
| `status:review` | In review |
| `status:open`, `status:close` | 바꾸지 않음 |

* 이슈를 닫으면 GitHub 가 Done 으로 바꿉니다. 닫힌 이슈의 상태는 바꾸지 않습니다.
* 상태 이름은 저장소의 상태 목록에서 category(`planned`, `started`)로 찾습니다. GitHub 의 이슈 상태는 public preview 라 바뀔 수 있습니다.
* 상태 기능이 없는 서버이거나 triage 이상의 권한이 없으면 경고만 남기고 라벨 전환과 작업을 계속합니다. Jira 는 건너뜁니다.
* `--no-status` 와 `--dry-run` 에서는 라벨과 GitHub 이슈 상태를 모두 바꾸지 않습니다.

## 승인 정책 키

`merge.autoProceed` 는 실행 중 명시적 값으로 켤 수 없습니다. 저장소 설정과 사용자 설정 중 한 곳이라도 `false` 면 `false` 가 이깁니다. 값을 읽지 못하면 `false` 로 보고 매번 묻습니다. `merge.noCi` 는 저장소 설정에서만 읽습니다.

`merge.autoProceed` 가 켜져 있어도 merge 와 이슈 close 는 승인 기록과 실행 직전 재검증을 거칩니다. 충돌 해소 push 는 비평 에이전트의 통과 판정을 기록한 뒤, 한쪽 경로를 고를 결정과 warnings 가 없고 fast-forward 일 때 묻지 않고 실행합니다. 워크트리 정리는 자동 판정을 통과하면 승인 기록 없이 지웁니다. 조건은 [통합 검증과 이슈 close 절차](../skills/issue-merge/references/verify-and-close.md)에 있습니다.

## 묻지 않고 진행할 단계

`flow.until` 은 `/issue-start` 가 다음 행동, push, PR 생성, merge 승인을 묻지 않고 어디까지 진행할지 정합니다. 저장소 설정에서만 읽습니다.

```json
{ "flow": { "until": "merge" } }
```

| 값 | 저장소 설정 | `--until` 옵션 | 멈추는 곳 |
| --- | --- | --- | --- |
| 없음 | 기본 | 기본 | 단계마다 묻습니다 |
| `pr` | 가능 | 가능 | PR 을 만든 뒤 |
| `merge` | 가능 | 가능 | merge, 통합 검증, 이슈 close, 정리를 끝낸 뒤 |
| `release` | 거절 | 가능 | `issue-version` 으로 넘어가 태그와 릴리즈를 내고 후속 작업을 실행한 뒤 |

옵션이 저장소 설정보다 우선합니다. 릴리즈는 되돌리기 어려워 `release` 는 실행할 때 옵션으로만 받습니다. 정한 값은 이슈마다 `<git-common-dir>/samsara/flows/<번호>.json` 에 승인 근거로 남습니다. 검사는 그대로 돌고, 실패하거나 사람의 결정이 필요하면 멈추고 묻습니다. 중단 조건은 [진행 범위 규칙](../skills/issue-start/references/flow-until.md)에 있습니다.

`/issue-version` 도 같은 값을 따릅니다. `flow.until` 이 `merge` 면 버전 PR 을 묻지 않고 merge 하고 멈춥니다. 릴리즈까지 가려면 `/issue-version patch --until release` 처럼 옵션을 줍니다.

## 릴리즈 뒤에 실행할 작업

`/issue-version <단계> --until release` 가 릴리즈를 낸 뒤 실행할 명령과 스킬입니다. 저장소 설정에서만 읽습니다.

```json
{
  "release": {
    "commands": ["sh scripts/update-devices.sh"],
    "skills": ["/announce-release"]
  }
}
```

| 키 | 값 | 비워 두면 |
| --- | --- | --- |
| `release.commands` | 셸 명령 목록. 저장소 루트에서 차례로 실행하고, 하나가 실패하면 나머지는 실행하지 않습니다. `SAMSARA_RELEASE_TAG`, `SAMSARA_RELEASE_VERSION` 환경변수를 받습니다 | 실행하지 않음 |
| `release.skills` | 명령이 모두 성공한 뒤 에이전트가 부를 스킬 목록 | 부르지 않음 |

처음 실행하거나 내용이 바뀌면 전체를 가리지 않고 보여 주고 확인받습니다. 토큰 같은 비밀값은 여기에 적지 말고 환경변수나 스크립트에서 읽으세요. 확인한 내용의 해시는 `<git-common-dir>/samsara/release-after-approval.json` 에만 남고 저장소에 올라가지 않습니다. 명령이 부르는 스크립트 파일의 내용이 바뀐 것은 알아채지 못합니다. 확인받지 않은 작업은 실행하지 않습니다. 후속 작업이 실패해도 릴리즈는 그대로 두고 실패를 따로 알립니다.

## 값 검사

허용되지 않는 값(`"git": { "provider": "foo" }`, 문자열 `"false"` 같은 잘못된 형식)을 쓰려 하면 `SETTINGS_INVALID` 로 멈추고 파일은 그대로 둡니다. 파일에 이미 잘못된 값이 있으면 그 키를 읽을 때 처리합니다.

| 키 | 잘못된 값을 만났을 때 |
| --- | --- |
| `provider.type` | 다른 트래커에 쓰지 않도록 멈춥니다 |
| `docs.type` | 게시 경고를 냅니다 |
| `issue.createMode` | 경고한 뒤 `issue-first` 로 동작합니다 |
| `worktree.layout` | 배치를 다시 묻습니다 |
| `merge.resolverRunner` | 경고한 뒤 설치 상태로 정합니다 |
| `git.provider` | 세션 시작 점검은 `native` 로 봅니다 |
| `merge.autoProceed` | `false` 로 봅니다 |
| `flow.until` | 착수하기 전에 멈춥니다. `--until` 을 주면 설정을 읽지 않습니다 |
| `release.*` | 릴리즈를 시작하기 전에 멈춥니다 |
| `session.*` | tab 을 열기 전에 멈춥니다. `LAUNCH` 를 직접 넘기면 실행 설정은 읽지 않습니다 |

플러그인이 모르는 키는 지우지 않고 남기며, 새로 생길 때 경고 한 줄을 냅니다.

토큰·비밀번호처럼 보이는 키(`token`, `password`, `secret`, `apiKey` 등)와 GitHub 토큰 형태의 값은 `SETTINGS_SECRET` 으로 거부합니다. 토큰은 환경변수에 두고 그 이름을 `tokenEnv` 에 적습니다.

설정을 쓰는 node 경로(`issue-merge ci --set`, 배치·기준 브랜치 기록, 세션 시작 점검, gh-setup 의 node 경로)는 같은 저장 함수를 거칩니다. gh-setup 의 python 경로도 lock 안에서 자기 키만 얹어 원자적으로 씁니다. 이 경로는 키별 스키마 검사(`SETTINGS_INVALID`)를 하지 않지만 GitHub 토큰 형태의 값은 `SETTINGS_SECRET` 으로 거부합니다. sh·ps1 폴백은 파일이 없을 때만 만듭니다.

## 외부 연동

### Jira

이슈의 생성·조회·코멘트·라벨·종료를 Jira 로 돌립니다. PR 은 계속 GitHub 에 올라가므로 `gh` 로그인은 그대로 필요합니다. `~/.issue/settings.json` 에 적습니다.

```json
{
  "provider": {
    "type": "jira",
    "jira": {
      "baseUrl": "https://acme.atlassian.net",
      "projectKey": "ACME",
      "email": "me@acme.com",
      "tokenEnv": "JIRA_API_TOKEN"
    }
  }
}
```

토큰은 `tokenEnv` 가 가리키는 환경변수에 둡니다. 선택 키와 번호 표기 규칙은 [이슈 워크플로 설정](../skills/issue-create/references/provider-settings.md)에 있습니다.

### Confluence

`docs.type` 을 `confluence` 로 두면 Confluence Cloud 에 증거 리포트를 페이지로 올리고 webp 증거를 첨부합니다. 게시에 실패하면 경고를 남기고 흐름은 이어집니다.

```json
{
  "docs": {
    "type": "confluence",
    "confluence": {
      "baseUrl": "https://acme.atlassian.net/wiki",
      "spaceKey": "ENG",
      "parentPageId": "123456",
      "email": "me@acme.com",
      "tokenEnv": "CONFLUENCE_API_TOKEN"
    }
  }
}
```

`baseUrl`, `spaceKey`, `parentPageId`, `email` 은 필수입니다. `tokenEnv` 를 생략하면 `CONFLUENCE_API_TOKEN` 을 읽습니다. 위 값은 예시입니다.
