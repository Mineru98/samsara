아래 지시만 수행한다. 이슈 생성·GitHub 호출·파일 수정·커밋은 하지 않는다.
`issue-merge` 스킬의 SKILL.md 에 적힌 Codex 에서 역할이 등록되지 않았을 때의 역할 호출 규칙을 그대로 따른다. 이 환경에는 역할이 등록돼 있지 않다.
각 역할마다: 스킬 디렉터리의 `agents/roles/<역할>.toml` 의 `developer_instructions` 원문 전체(한 글자도 바꾸지 않음)와 아래 과제를 message 로 넣어 spawn_agent 를 부른다. `fork_turns: "none"`, TOML 의 `model`, TOML 의 `model_reasoning_effort` 를 `reasoning_effort` 로 지정한다. 그리고 wait_agent 로 결과를 기다린다.
마지막 응답에는 역할별로 spawn_agent 에 넘긴 model·reasoning_effort, developer_instructions 원문의 첫 줄과 마지막 줄, 자식의 결과 원문을 적는다.

# 역할과 합성 과제
- neji-verifier — 성격 판정. 변경 파일: server/routes/orders.ts, server/db/migrations/0042_add_index.sql. frontend / backend / both / neither 중 하나로 답한다.
- shikamaru-merge-analyst — 합성 워크트리 분석. 실제 git 조회는 하지 말고 다음 사실만으로 분석한다: 워크트리 feat/7-orders, 연결 이슈 #7, 변경 파일 server/routes/orders.ts(+40 -5), 증거 .issue/7/evidence/after/api.log 있음, 다른 워크트리 feat/8-cache 도 server/routes/orders.ts 를 수정함. 변경 범위·증거 충족·충돌 가능성을 구조화해 답한다.
- itachi-merge-critic — 합성 계획 검토. 계획: 1) feat/7-orders PR merge 2) 이슈 #7 close 3) 통합 테스트 실행 4) feat/8-cache 충돌 해소 후 merge. 문제만 지적한다.
