## 작업 요약

QA cycle 7 의 M01·M03·M04 를 고쳤다. 이제 node·python 이 없는 기계에서도 gh-env 의 네 구현(node·python·sh 폴백·ps1 폴백)이 모르는 명령, 설정 권한, arch 판정에서 같은 결과를 낸다.
- M01: `gh-env.sh` 폴백이 모르는 명령을 ps1 과 같은 `✗ 알 수 없는 명령: …` 한 줄과 exit 2 로 거부한다.
- M03: umask 와 관계없이 새 `~/.issue` 는 0700, 새로 쓰거나 옛 위치에서 옮긴 `settings.json` 은 0600 이다.
- M04: `platform` 이 없거나 null 인 설정에서 `gh_env.py plan` 이 node 처럼 감지한 arch 로 계획한다.

화면 변경이 없어 캡처 대신 터미널 출력으로 증거를 남겼다. 재현 하네스 [`qa8-repro.sh`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa8-repro.sh) 는 QA 증거 `ps1.sh` C절, `sec-41`·`sec-42`, `72-plan-arch.sh`·`75-binary-fallback-arch.sh` 를 하나로 묶었다. HOME 은 mktemp 폴더이고, 첫 줄에서 메인 체크아웃을 가리키면 멈춘다. 같은 하네스를 main `eb2aca2`(git archive)와 이 브랜치 `c774392` 에 돌렸다.

## 변경 전후

| 완료 기준 | 전 (`eb2aca2`) | 후 (`c774392`) |
| --- | --- | --- |
| M01 ① `sh폴백 bogus` | `rc=1`, `✗ 알 수 없는 모드: bogus (…)` | **`rc=2`, `✗ 알 수 없는 명령: bogus (…)`** (ps1 과 같음) |
| M01 ② `grep -n 'exit [0-9]' gh-env.sh` 전수 | `254: exit 1` 1곳 | **`254: exit 2` 1곳**. 폴백 안 인자 오류 경로는 이 한 곳뿐이다 |
| M01 ③ 테스트 | 없음 | `gh-env.test.mjs` 에 폴백 PATH 사례 추가. eb2aca2 에서 실패, 지금 통과 |
| M01 ④ 같은 PATH 의 detect·status·plan·login·config·install | - | stdout·stderr·exit diff **0** (A절에서 bogus 줄과 254행만 다름) |
| M03 umask 0000·0002·0022·0077 × node·python·sh·ps1 × 새 설정·이관(옛 0600)·이관(옛 0644), 48조합 | 불일치 **24** | 불일치 **0** |
| M04 4상태 × 3구현 `대상:` 줄 | python 만 2상태에서 `x64` | **12줄 모두 `debian / arm64`** |
| M04 macos 다운로드 파일 | python `macOS_amd64.zip` | **3구현 모두 `macOS_arm64.zip`** |

M03 전 불일치 24조합(B절):

| 구현 | 새 설정 | 옛 위치 이관 |
| --- | --- | --- |
| node | 0700/0600 (일치) | 폴더가 umask 대로 777·775·755 |
| python | 777/666, 775/664, 755/644 | 같음(옛 0600 도 644 가 됨) |
| sh 폴백 | 777/666, 775/664, 755/644 | 폴더 umask, 파일은 옛 파일 mode 그대로 |
| ps1 폴백 | 0700/0600 (일치) | 0700/0600 (일치) |

umask 0077 은 전부터 네 구현 모두 0700/0600 이었다.

원인과 수정은 다음과 같다.
- `gh-env.sh` 254행이 `exit 1` 이었다. 폴더는 `mkdir -p -m 700` 로 만들고, 새 파일은 `umask 077` 하위 셸에서 만든다. 이관 파일은 `chmod 600` 을 건다.
- `gh_env.py` 에는 원인이 셋 있었다. 설정 쓰기(`_write_atomic`)와 이관(`migrate_settings`)이 mode 를 정하지 않았다. lock 폴더 `mkdir(parents=True, mode=0o700)` 은 중간 폴더 `~/.issue` 를 umask 대로 만들었다. 세 곳 모두 폴더 0700, 새 파일·이관 파일 0600 으로 고쳤다.
- `tools/shared/issue-settings.mjs` 의 `prepareTarget` mkdir 에 `mode: 0o700` 만 더했다. node 의 새 설정 경로는 lock 폴더가 먼저 0700 으로 만들어서 문제가 없었다. 이관 경로만 이 mkdir 이 먼저 돌았다. #355 탭이 같은 파일의 다른 곳을 고치므로 이 한 줄만 바꿨다. 사본은 `build-shared-modules` 로, 번들은 `build-phase-capability-bundle` 로 다시 만들었다.
- `gh_env.py` 의 `plan_context` 기본값이 `"x64"` 고정이었다. `detect_arch()` 를 detect 와 함께 쓰도록 바꿨다. 리뷰 지적에 따라 `plan_context`·`emit` 은 `platform: null` 도 빈 객체로 읽는다(전에는 AttributeError 스택이 났다).
- 같은 계열 전수: `gh_env.py` 의 `settings.get("platform", {})` 은 927·933·937행(`plan_context`)과 1107·1108행(`emit`) 다섯 곳이었고 모두 고쳤다.

## 변경 파일

- `skills/gh-setup/scripts/gh-env.sh`: 모르는 명령 문구·exit 2, 설정 폴더 0700·파일 0600
- `skills/gh-setup/scripts/gh_env.py`: 설정·lock 폴더 0700, 새 파일·이관 0600, `detect_arch()`, `platform` null 처리
- `tools/shared/issue-settings.mjs`: `prepareTarget` 폴더 mode 0700 (사본 7개는 빌드로 다시 만듦)
- `skills/{issue-start,issue-end,issue-merge}/contracts/issue-phase-capability-bundle-v1.json`: 빌드로 다시 만듦
- `skills/gh-setup/scripts/gh-env.test.mjs`: 사례 3개 추가(폴백 bogus, umask 000·002·022·077 × node·python·sh × 새 설정·이관, platform 없음·null), 폴백 PATH 도우미에 `chmod` 추가
- `README.md`: `node scripts/platform-table.mjs` 로 저장소 검사 행 다시 만듦

## 검증

- 재현: [`qa8-before.txt`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa8-before.txt) → [`qa8-after.txt`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa8-after.txt) (pwsh 7.7.0, Linux aarch64)
- 새 테스트를 eb2aca2 코드에 돌리면 3건 모두 실패한다. 이유는 exit 1, node 이관 폴더 777, python `x64` 다: [`qa8-tests-before.txt`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa8-tests-before.txt). 이 브랜치에서는 통과한다.
- 전체 회귀: TMPDIR 을 저장소 밖에 두고 `node --test $(git ls-files '*.test.mjs')` 를 돌렸다. 1212건 중 통과 1202, 실패 0, skip 10(Worktrunk 없음): [`qa8-full-tests.txt`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa8-full-tests.txt)
- `sh scripts/check-shared.sh`(76개 사본 일치), `node scripts/build-phase-capability-bundle.mjs --check`(3개 번들 일치), `node scripts/platform-table.mjs --check` 통과
- 코드 리뷰(issue-review, 별도 서브에이전트): 1차 medium 1 과 2차 medium 2 를 고쳤다. 3차는 `c774392` 를, 4차는 README 표 한 줄(`88f6f29`)을 봤다. 최종은 critical 0 / high 0 / medium 0 / low 5 다: [`review.json`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/review.json)
- 수정 뒤 독립 QA(fe-qa) cycle 8 재검증 항목은 체크하지 않았다.

## 남은 이슈

리뷰 low 5건이다. 범위 밖이거나 결정이 필요해서 고치지 않았다.
- `prepareTarget` 은 저장소 쪽 `.issue/settings.json` 을 쓸 때도 불린다. 그래서 저장소 `.issue` 폴더도 새로 만들 때 0700 이 된다(umask 022 기준 전 755). M03 범위는 `~/.issue` 다.
- `platform` 객체 안의 `os`·`family` 값이 null 이면 `emit` 에서 python 은 `OS=None`, node 는 `unknown` 을 찍는다. 기본값 처리는 이번 변경 전부터 있었다.
- `detect_arch()` 는 arm64 가 아니면 모두 `x64` 다. node 는 `process.arch` 를 그대로 쓰므로 ppc64·s390x 같은 호스트에서는 `대상:` 줄이 다르다. 내려받을 파일은 양쪽 모두 amd64 다(추론).
- 이와 같은 이유로 새 M04 테스트는 arm64·x64 가 아닌 호스트에서 실패한다.
- python 은 임시 설정 파일을 만든 뒤 0600 으로 바꾼다. umask 000 이고 `~/.issue` 가 이미 0755 같은 폴더일 때 짧은 틈이 생긴다.
