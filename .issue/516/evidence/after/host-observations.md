# Codex 착수 게이트 부분 검증

기준 커밋 `9632991309846f76399aead49ef74af575b35827`, Codex CLI `0.175.0`, samsara `0.4.6`.

| 관측 | 확인한 결과 |
| --- | --- |
| 격리 설치 | 빈 임시 HOME에서 로컬 `plugin marketplace add`와 `plugin add` 성공. 설치본에 `hooks.json` 존재. |
| 호스트 등록 | 별도 격리 세션에서 `initialize`, `account/read`, `hooks/list` 응답 성공. `PreToolUse` 2개와 `SessionStart` 1개 모두 `enabled: true`, `trustStatus: untrusted`. 모델 턴은 시작하지 않음. |
| 신뢰 화면 | 오프라인 대화형 세션에서 `/hooks` 신뢰 화면이 열렸음을 확인하지 못함. 신뢰 우회 옵션을 사용하지 않음. |
| 실제 hook 호출 | **신뢰 승인 미확보로 미검증.** 실제 입력·작업 디렉터리, gate 전 편집 거부와 합성 ready 후 편집 허용, main·ready에서의 정상 명령 위임과 읽기 허용 모두 미검증. |

`node --test hooks/start-gate-codex.test.mjs`의 합성 테스트 40개 통과는 실제 호스트 집행 증거가 아니다. 사용자 설정은 변경하지 않았고 임시 인증 사본과 원본 로그는 제거했다.
