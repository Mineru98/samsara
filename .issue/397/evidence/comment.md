## 작업 요약

`gh_env.py` 가 `platform` 을 읽는 두 곳(`plan_context`, `emit`)이 `settings.get("platform") or {}` 로 falsy 값만 걸렀습니다. 문자열·숫자·true·비지 않은 배열은 그대로 넘어가 `.get` 에서 `AttributeError` 가 났습니다.
`platform_of(settings)` 를 두어 dict 가 아니면 빈 객체로 읽게 했습니다. node 의 옵셔널 체인과 같은 판정입니다.

## 변경 전후

화면이 없는 CLI 수정이라 캡처 대신 재현 출력을 남겼습니다. 같은 스크립트로 node·python·sh 폴백 × `plan`·`detect`·`status` × `platform` 7가지 값(`"x"`, `5`, `true`, `["x"]`, `[]`, `null`, `{}`)을 격리 HOME 에서 실행했습니다.

| 지표 | 전 | 후 |
| --- | ---: | ---: |
| python exit 1 조합 (21개 중) | 8 | **0** |
| python Traceback·AttributeError 포함 조합 | 8 | **0** |
| node·python·sh `대상:` 줄 불일치 (plan 7개 중) | 4 | **0** |

원본: `.issue/397/evidence/before/repro.txt`, `.issue/397/evidence/after/repro.txt`

## 변경 파일

- `skills/gh-setup/scripts/gh_env.py`: `platform_of` 추가, 두 호출처 교체
- `skills/gh-setup/scripts/gh-env.test.mjs`: #356 테스트 입력에 `null, 'x', 5, true, ['x'], [], {}` 추가. 수정 전 코드에서 실패, 수정 후 통과 확인

## 검증

- `node --test $(git ls-files '*.test.mjs')`: tests 1215, pass 1203, fail 0, skipped 12
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `node scripts/platform-table.mjs --check`: 모두 exit 0
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 0 / low 1

## 남은 이슈

- 리뷰 low: 테스트 루프가 `detect` 를 부르지 않습니다. `detect` 는 `platform` 을 새로 덮어써 이번 결함과 무관하고, 재현 스크립트에서 7가지 값 모두 node·python exit 0 을 확인했습니다.
- 같은 종류의 결함이 `gh`·`downloaders` 키에도 있어 [#398](https://github.com/Mineru98/samsara/issues/398)(version:0.4.1)로 분리했습니다.
