## 작업 요약

릴리즈 전 검사를 한 명령으로 묶었다. `sh scripts/release-check.sh` 가 전체 회귀(파일 단위 `node --test`), `check-shared`, capability bundle `--check`, `platform-table.mjs --check`, `verify-distribution` 을 모두 돌리고, 하나라도 실패하면 `RELEASE_CHECK=fail <항목>` 과 exit 1 로 끝난다.
`issue-version` 1단계(bump PR)는 저장소에 이 파일이 있으면 bump 전에 돌리고, 실패하면 bump PR 을 만들지 않는다. issue-version 은 다른 저장소에서도 쓰는 스킬이라 스크립트 코드에 samsara 전용 검사를 넣지 않고 SKILL.md 절차로 연결했다.
결정: CI 는 넣지 않는다. macOS·Windows(T40)는 각 OS 에서 같은 스크립트를 돌린다. 이 기계에 없는 OS 와 pwsh 는 러너가 `skip:` 사유로 남긴다. 09 R-17 에 이 결정을 적었다.

화면 변경이 없어 캡처 대신 터미널 출력으로 증거를 남겼다.

## 변경 전후

| 완료 기준 | 전 (`7ac9b3e`) | 후 (`72aaf10`) |
| --- | --- | --- |
| 한 명령으로 전체 회귀와 검사 | 러너가 `.issue/219`·`.issue/263` 증거 폴더 사본뿐. `scripts/release-check.sh` 없음 | **`sh scripts/release-check.sh`**. 회귀 64개 파일 1215건 중 1203 통과, 실패 0, skip 12. 네 검사 모두 exit 0. `RELEASE_CHECK=pass` |
| 실패 전파 | - | README 측정이 낡은 상태(`d7234e3`)에서 `platform-table exit=1` 이 나자 **`RELEASE_CHECK=fail platform-table`, exit 1** |
| 릴리즈 전에 자동으로 돈다 | issue-version 3단계에 검사 없음 | **issue-version 3단계 첫 절차와 hard-rule** 에 bump 전 실행·실패 시 중단 |
| 없는 플랫폼 | 표시 없음 | `skip: macOS·Windows 실행(T40) 이 기계는 Linux 다…`, `skip: pwsh 없음…` |
| 09 R-17 | "다음 배치 #341" | #341 결정 기록 |

원본 로그는 [before/state.txt](https://github.com/Mineru98/samsara/blob/main/.issue/341/evidence/before/state.txt), [after/release-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/341/evidence/after/release-check.txt), [after/release-check-stale-readme.txt](https://github.com/Mineru98/samsara/blob/main/.issue/341/evidence/after/release-check-stale-readme.txt).

## 변경 파일

- `scripts/release-check.sh`: 릴리즈 전 검사 러너 (219 러너를 옮기고 platform-table `--check`, 실패 집계, skip 사유를 더함)
- `skills/issue-version/SKILL.md`: 3단계 bump 전 실행, hard-rule 한 줄
- `docs/architecture/0.4.0/09-risk-register.md`: R-17 결정
- `README.md`: 저장소 검사 행을 이 브랜치 커밋에서 다시 잼 (`platform-table --check` 통과 조건)

## 검증

- `sh scripts/release-check.sh` (Linux aarch64, node v24.22.1, `72aaf10`): exit 0, `RELEASE_CHECK=pass`
- 같은 러너를 README 재측정 전(`d7234e3`)에 돌려 exit 1 확인
- `sh scripts/release-check.sh --help` exit 0, `--bogus` exit 2
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 1 / low 4

## 남은 이슈

- 리뷰 지적 5건(상대 경로 tap 디렉터리가 저장소 루트 기준으로 풀림, git 저장소 밖 실행 시 회귀 0건 통과, 추적 안 된 테스트 누락, SIGINT 시 임시 폴더 잔존, `# todo` 미집계)과 macOS·Windows·pwsh 실측은 [#407](https://github.com/Mineru98/samsara/issues/407) (version:0.4.2)로 넘겼다.
- 코드가 바뀌면 README 저장소 검사 행을 `node scripts/platform-table.mjs` 로 다시 재야 `release-check` 가 통과한다. 의도한 동작이다.
