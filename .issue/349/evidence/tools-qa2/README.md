# QA cycle 2 재현 하네스

- `s21-number-args.sh`·`fixture.sh`·`fake-gh` 는 `qa/0.4.0/cycle-2/qa-edge-evidence/` 원본을 그대로 복사해 썼다. 이 폴더에는 원본을 다시 싣지 않았다.
- 대상 체크아웃은 before 가 `git archive origin/main`(5c37964), after 가 `git archive HEAD`(87fb524)다. `$S/repo` 에 풀고 `$S/fakebin/gh` 에 가짜 gh 를 두었다.
- 두 번 모두 `HOME` 을 스크래치 임시 폴더로 바꿔 실행했다. 실제 `~/.issue` 는 읽거나 쓰지 않는다.
- `v05-probe.sh` 는 s21 이 다루지 않는 위치 인자 `context abc` 와 `deps 00`·`#0`·`7 0` 을 같은 가짜 gh 로 잰다. 각 행의 `gh=` 는 가짜 gh 호출 수, `stdoutB` 는 stdout 바이트 수다.
- 실행: `bash v05-probe.sh <S>` (`<S>` 아래에 `repo/`·`fakebin/gh` 필요, `fixture.sh` 는 같은 폴더).
