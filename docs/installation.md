# 설치 상세

설치 순서는 [README 의 설치](../README.md#설치)에 있습니다. 이 문서는 호스트별 차이와 세션 시작 점검의 동작을 다룹니다.

## Claude Code

터미널에서 마켓플레이스를 등록하고 플러그인을 설치합니다.

```bash
claude plugin marketplace add Mineru98/samsara
claude plugin install samsara@samsara
```

세션 안에서는 `/plugin marketplace add Mineru98/samsara`, `/plugin install samsara@samsara` 를 씁니다.

## Codex CLI

```bash
codex plugin marketplace add Mineru98/samsara --ref main
codex plugin add samsara@samsara
```

`--ref` 로 브랜치나 태그를 고를 수 있습니다. Codex 의 플러그인 마켓플레이스는 CLI 버전에 따라 옵션이 달라질 수 있습니다. 명령이 동작하지 않으면 `codex plugin --help` 로 확인합니다.

## 세션 시작 CLI 점검

플러그인은 세션을 시작할 때 `hooks/check-cli.sh` 를 한 번 실행해 CLI 의 설치 여부와 버전을 점검합니다.

| 구분 | CLI | 최소 버전 |
| --- | --- | --- |
| 필수 | `git`, `node`, `gh` | git 2.41, Node 18 |
| 기능별 | `gh-attach`(private 저장소 증거 업로드), `herdr`(`herdr-orch`·`issue-watch`), `ocr`(`issue-review`) | - |
| 선택 | `wt`(Worktrunk) | 0.81.0 |

다음은 점검하지 않습니다.

* GitHub 로그인 상태. `gh auth status` 로 직접 확인합니다.
* `python3`(`herdr-orch`, `issue-watch`, 시안 서버)
* Playwright 와 webp 변환기(UI 증거 캡처)
* `cc`·`cx` 셸 함수(`herdr-orch`, `issue-watch`)

모두 정상이면 아무것도 출력하지 않습니다. 없거나 최소 버전보다 낮으면 OS 에 맞는 설치·업데이트 명령을 출력합니다. 설치를 직접 실행하지는 않습니다. Ubuntu 22.04 에서는 git 에 대해 `sudo apt-get install -y git` 을 안내하는데, 기본 저장소가 2.34.1 이라 이 명령으로는 해결되지 않습니다. [README 의 Ubuntu 절차](../README.md#2단계-필수-도구)를 따릅니다.

`gh` 설치 명령은 `gh-setup` 과 같은 계획을 씁니다. `wt` 는 `git.provider` 가 `worktrunk` 나 `auto` 일 때만 안내하고, 그 밖에는 미설치로 기록만 합니다. Windows 에서는 winget 이 설치하는 `git-wt` 를 찾습니다(`wt` 는 Windows Terminal 입니다). node 가 없으면 Node.js 안내만 출력하고 기록은 건너뜁니다. 설정 파일에 쓸 수 없어도 안내는 출력하고 경고 한 줄을 덧붙입니다. 점검이 실패하거나 CLI 가 응답하지 않아도 세션은 막히지 않습니다.

### 점검 기록

점검 결과는 `~/.issue/settings.json` 의 `cli` 키에 남습니다. 도구마다 이름, 경로, 버전, 점검 시각, `status`(`ok`·`missing`·`outdated`·`unknown`)를 기록합니다. 다른 설정 키는 그대로 둡니다. `unknown` 은 실행 파일은 있지만 버전을 읽지 못한 경우로, 설치된 것으로 보고 안내하지 않습니다.

```bash
node -e "console.table(require(require('os').homedir() + '/.issue/settings.json').cli)"
```

`cli` 키에는 상태만 있고 설치 명령은 없습니다. 설치 명령은 스크립트를 터미널에서 직접 실행해 확인합니다.

### 호스트별 표시

두 CLI 모두 플러그인 루트의 `hooks/hooks.json` 을 읽으므로 같은 스크립트가 연결됩니다.

* **Claude Code** 는 설치만 하면 실행합니다.
* **Codex** 는 플러그인 hook 을 신뢰하기 전까지 실행하지 않습니다. 설치하거나 업데이트한 뒤 세션에서 `/hooks` 로 검토하고 신뢰합니다.

Claude Code 와 Codex 에서는 안내를 `systemMessage` 로 내서 사용자 화면에 보이게 하고, 같은 내용을 모델 컨텍스트(`additionalContext`)에도 넣습니다. 평문 출력은 모델에게만 전달되기 때문입니다. 스크립트를 터미널에서 직접 실행하면 평문으로 출력합니다.
