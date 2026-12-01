## 작업 요약

CLI 의 사용법·도움말·오류 문구를 한 규칙으로 맞췄다. 사용자와 오케스트레이터는 이제 모든 Node CLI 의 `--help` 를 실패 없이 읽을 수 있고, 잘못 부르면 원인 한 줄과 사용법을 같은 exit 2 로 받는다.
규칙은 `docs/architecture/0.4.0/19-error-code-map.md` 의 "CLI 출력 규칙" 절 한 곳에 적었고, `scripts/cli-usage.test.mjs` 가 진입점마다 실행해 지킨다.
QA cycle 1 의 D41·D42·D43·D44·D48·D49·D50 을 최신 main 에서 먼저 재현했고(이미 해소된 항목 없음), 같은 절차로 해소를 확인했다.

## 변경 전후

재현 절차는 QA 증거(`help-streams.sh`, cli-ux `01`·`02`·`08`·`12`·`14`·`15`, install `21`)를 하나로 묶은 [`repro.sh`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/repro.sh) 다. 가짜 gh·herdr 는 호출 기록만 남기고 실패하며, HOME 은 빈 임시 폴더다. 전은 main `585ac12`(수정 전 워크트리), 후는 `5b35a05` 이다.

| 완료 기준 | 검사 수 | 전 (통과/실패) | 후 (통과/실패) |
| --- | ---: | ---: | ---: |
| ① Node CLI 9개 `--help`·`-h`·인자 없음·모르는 명령 | 35 | 3 / 32 | **35 / 0** |
| ② usage 의 `overview`·`phase`, `overview abc`, phase 오류 문구 | 8 | 0 / 8 | **8 / 0** |
| ③ herdr-orch 7개 인자 없음·`--help` (exit 2·한국어·herdr 0회) | 14 | 0 / 14 | **14 / 0** |
| ④ `undefined` 누출, `ERROR:` 접두어, 규칙 문서 | 7 | 0 / 7 | **7 / 0** |
| ⑤ gh-env `--os`·config, ps1 폴백 os·권한, issue-review record | 12 | 0 / 12 | **12 / 0** |
| 합계 | 76 | 3 / 73 | **76 / 0** |

대표 사례는 다음과 같다.

| 명령 | 전 | 후 |
| --- | --- | --- |
| `issue-merge.mjs --help` | stderr, exit 1 | stdout, exit 0 |
| `issue-review.mjs` (인자 없음) | exit 0 | `✗ 명령이 필요하다` + 사용법, exit 2 |
| `issue-start.mjs overview abc` | `알 수 없는 옵션: abc` | `이슈 번호가 아니다: abc`, exit 2 |
| `end-tab.sh --help` | Python Traceback, herdr 20회 호출 | `사용법: end-tab.sh <agent-name>`, exit 2, herdr 0회 |
| `issue-merge.mjs status 7` | `모르는 상태: undefined` | `상태가 필요하다 (가능: open\|plan\|in-process\|review\|close)` |
| `gh-env.mjs plan --os darwin` | debian 계획, exit 0 | `--os 는 macos\|linux\|wsl\|windows 중 하나다`, exit 2 |
| `gh-env.ps1 detect` (node 없는 Linux pwsh) | `windows/windows/x64`, 775/664 | `linux/debian/arm64`(node 와 같음), 700/600 |
| `gh-env.ps1 detect` (구 경로 `~/.issue-plugin` 설정 0644 를 옮김) | 0644 그대로 | 폴더 700, 파일 600 (`gh-env.test.mjs` 실행 테스트) |
| `issue-review record --target deadbeef` | "코드가 바뀌었다" | `--target 의 커밋을 이 저장소에서 찾지 못했다` |

원본은 [before/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/before/summary.txt)·[before/raw.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/before/raw.txt), [after/summary.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/after/summary.txt)·[after/raw.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/after/raw.txt) 이다.

## 변경 파일

- `tools/shared/issue-tracker.mjs` 는 상태 인자가 없거나 틀리면 가능한 값을 알린다.
- `tools/shared/issue-common.mjs`·`tools/shared/capture.mjs` 는 `ERROR:` 접두어를 `✗` 로 바꿨고, capture 는 사용법 규칙을 따른다. 스킬 사본과 phase capability bundle 은 빌드로 다시 만들었다.
- issue-create·issue-start·issue-end·issue-merge·issue-review·issue-version·gh-env·convention·attribution-cleanup 진입점은 `--help` 를 stdout·exit 0 으로, 인자 없음·모르는 명령을 원인 한 줄·사용법·exit 2 로 낸다. 사용법 머리말은 `사용법:` 이다.
- issue-start usage 에 `overview`·`status`·`phase` 를 더했고 issue-end·issue-merge usage 에 `phase` 를 더했다. `issue-observe.mjs` 는 overview 의 숫자 아닌 인자를 번호 오류로 알린다. phase 오류 3곳은 `✗ <CODE>: <한국어 원인>` 이다.
- `issue-review.mjs record` 는 없는 커밋, 없는 입력 파일, JSON 아닌 입력을 각각 원인대로 알린다.
- `skills/herdr-orch/scripts/*.sh` 7개는 herdr 를 부르기 전에 인자를 검사하고 한국어 사용법을 exit 2 로 낸다.
- `gh-env.mjs`·`gh_env.py` 는 `--os` 허용값과 값 누락을 검사하고, `config set` 빈 값을 거부하며, 비배열 키는 바꿀 곳을 알린다. `gh-env.ps1` 폴백은 node 와 같은 os·family·arch 를 기록하고, 새로 만들거나 구 경로에서 옮긴 설정을 폴더 0700·파일 0600 으로 둔다. Windows 는 node 경로처럼 권한을 따로 바꾸지 않고 사용자 프로필의 상속 ACL 을 쓴다.
- `docs/architecture/0.4.0/19-error-code-map.md` 에 "CLI 출력 규칙" 절을 더했다. `skills/issue-review/SKILL.md`·`skills/issue-create/references/attribution-cleanup.md` 의 exit 안내를 맞췄다.
- `skills/gh-setup/scripts/gh-env.test.mjs` 에 ps1 테스트 2개를 더했다. 정적 테스트는 pwsh 없이도 판정 표가 node 와 같은지, 설정을 만들거나 옮기는 모든 경로가 0700/0600 을 거는지 검사한다. 실행 테스트는 pwsh 가 있으면(PATH 또는 `SAMSARA_TEST_PWSH`) pwsh 만 든 PATH 로 폴백을 실제로 타고 node 와 platform·권한을 비교한다. 수정 줄을 빼면 둘 다 실패하는 것을 확인했다.
- `scripts/cli-usage.test.mjs` 를 새로 만들었다(7개 테스트). 옛 계약을 고정하던 테스트 5개(`security-secrets`, `issue-merge-resolve`, `issue-merge-args`, `attribution-cleanup`, `watch-tab`)의 기대값을 새 규칙에 맞췄다.

## 검증

- `node --test $(git ls-files '*.test.mjs')` (TMPDIR 은 `~/.cache` 아래) 결과 1027개 중 1015개 통과, 실패 0개, skip 12개다. 늘어난 skip 1개는 PATH 에 pwsh 가 없어 건너뛴 ps1 실행 테스트다. 이 테스트는 `SAMSARA_TEST_PWSH`(pwsh 7.7.0)로 따로 돌려 `gh-env.test.mjs` 27개가 모두 통과했다. [after/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/after/regression.txt)
- `sh scripts/check-shared.sh` 는 69개 사본이 일치하고, `node scripts/build-phase-capability-bundle.mjs --check` 는 97/97 일치·3개 사본 일치로 통과했다.
- 코드 리뷰(issue-review)를 4회 했다. 1회차는 critical 0·high 0·medium 3·low 6 이었고, 고친 뒤 2회차는 medium 1·low 4 였다. 오케스트레이터 지시로 medium(ps1 구 경로 이관 권한)을 고친 뒤 3회차는 테스트 견고성 medium 1·low 1 이었고, 이를 고친 4회차(`5b35a05`)는 지적 0건이다. 2회차 low 4건은 오케스트레이터 판단에 따라 남겼다. [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/review.json)
- 기준은 #367 이 들어간 main `952390e` 다. #368(doctor·observe·issue-merge-guard 문구)은 아직 열려 있어, 그 브랜치가 고치는 문구와 겹치지 않게 했다. merge 되면 main 을 다시 반영한다.
- 완료 기준 "수정 뒤 독립 QA(fe-qa) 재검증"은 오케스트레이터가 QA cycle 2 에서 확인한다.

## 남은 이슈

- (리뷰 low) `herdr-orch/SKILL.md` 의 `start-finish.sh` exit 2 안내가 "기다린다"만 말한다. 사용법 오류와는 stderr 첫 줄 `사용법:` 으로 구분된다.
- (리뷰 low) `issue-merge` 의 `ALLOWED_OPTIONS` 검사(받지 않는 옵션·값 없는 옵션)는 아직 exit 1·합니다체다. 테스트가 exit 1 을 고정하고 있다.
- (리뷰 low) `capture.mjs` 는 `--box-label` 순서 오류를 사용법 없이 exit 1 로 내고, 모르는 `--옵션` 을 조용히 받는다.
- (리뷰 low) `issue-start status abc open` 은 받은 값 대신 `(없음)` 을 보여 준다.
- 문체 규칙(해라체)은 문서로 정했지만 기존 합니다체 문구(issue-merge 안내 등)는 일괄 변환하지 않았다. #368 이 고치는 문구와 겹치기 때문이다. 오케스트레이터는 문서화로 기준 ④ 를 충족한 것으로 봤다.
- (범위 밖, 별도 이슈 후보) node·python 경로도 구 경로 설정을 옮길 때 `~/.issue` 폴더를 0700 으로 만들지 않는다(umask 를 따름). python 경로는 새 파일도 0664 다. ps1 폴백이 더 엄격한 쪽이다.
- 기존 ps1 테스트(설정 폴더 권한 실패 사유)는 아직 `PATH=dirname(pwsh)` 를 써서, pwsh 가 node 와 같은 폴더에 있는 기계에서는 폴백을 타지 않을 수 있다.
- 이슈 범위 밖이라 고치지 않은 것으로 QA cycle 1 의 D45·D46·D47(인자 검증, W01) 이 있다.
