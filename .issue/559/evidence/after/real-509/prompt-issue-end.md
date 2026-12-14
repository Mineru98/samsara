아래 지시만 수행한다. 이슈 생성·GitHub 호출·파일 수정·커밋은 하지 않는다.
`issue-end` 스킬의 SKILL.md 에 적힌 Codex 에서 역할이 등록되지 않았을 때의 역할 호출 규칙을 그대로 따른다. 이 환경에는 역할이 등록돼 있지 않다.
각 역할마다: 스킬 디렉터리의 `agents/roles/<역할>.toml` 의 `developer_instructions` 원문 전체(한 글자도 바꾸지 않음)와 아래 과제를 message 로 넣어 spawn_agent 를 부른다. `fork_turns: "none"`, TOML 의 `model`, TOML 의 `model_reasoning_effort` 를 `reasoning_effort` 로 지정한다. 그리고 wait_agent 로 결과를 기다린다.
마지막 응답에는 역할별로 spawn_agent 에 넘긴 model·reasoning_effort, developer_instructions 원문의 첫 줄과 마지막 줄, 자식의 결과 원문을 적는다.

# 역할과 합성 과제
- neji-verifier — 증거 완결성. before/login.png(1280x720, 크롬, 라이트 테마), after/login.png(1280x720, 크롬, 라이트 테마), report.md 있음. 짝·캡처 조건·리포트가 갖춰졌는지 판정한다.
