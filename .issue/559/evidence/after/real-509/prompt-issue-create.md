아래 지시만 수행한다. 이슈 생성·GitHub 호출·파일 수정·커밋은 하지 않는다.
`issue-create` 스킬의 SKILL.md 에 적힌 Codex 에서 역할이 등록되지 않았을 때의 역할 호출 규칙을 그대로 따른다. 이 환경에는 역할이 등록돼 있지 않다.
각 역할마다: 스킬 디렉터리의 `agents/roles/<역할>.toml` 의 `developer_instructions` 원문 전체(한 글자도 바꾸지 않음)와 아래 과제를 message 로 넣어 spawn_agent 를 부른다. `fork_turns: "none"`, TOML 의 `model`, TOML 의 `model_reasoning_effort` 를 `reasoning_effort` 로 지정한다. 그리고 wait_agent 로 결과를 기다린다.
마지막 응답에는 역할별로 spawn_agent 에 넘긴 model·reasoning_effort, developer_instructions 원문의 첫 줄과 마지막 줄, 자식의 결과 원문을 적는다.

# 역할과 합성 과제
- neji-verifier — 중복 검사. 지금 요청: "로그인 화면의 버튼 색을 브랜드 색으로 바꾼다". 검색 결과: #101 "로그인 버튼 색상을 브랜드 컬러로 교체"(open), #102 "결제 실패 시 오류 문구 개선"(open). 실질적으로 같은 이슈 번호 또는 없음을 한 줄로 답한다.
