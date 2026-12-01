QA cycle 2 하네스(qa-func-merge-evidence/A/harness·A/scripts/s216e-closecrash.sh·B/215·B/fakegh)를 세션 scratchpad 로 복사해 돌렸다.
바꾼 것은 경로뿐이다. lib.sh 의 S·E 를 scratchpad 로, R 을 `QA_REPO` 환경변수(검사할 저장소)로 바꿨다. 가짜 gh 는 원본 그대로다(`issue view` 가 코멘트를 돌려주지 않는다).
HOME·TMPDIR 은 하네스의 mk()·mkenv.sh 가 샌드박스 폴더로 지정한다. 실제 ~/.issue·~/.claude·~/.codex 는 건드리지 않았다.
before 는 수정 전 워크트리(origin/main 68bd973), after 는 d6eefb8 에서 같은 run.sh 로 실행했다.
