## 작업 요약

QA cycle 6 의 Z01(K01, K02)을 고쳤습니다. `gh_env.py` 가 손상된 설정 파일(JSON 아님, 객체 아님, UTF-8 아님, schemaVersion 이 0 이상의 정수가 아님)을 node 와 같은 `✗ SETTINGS_CORRUPT: <경로>` 한 줄과 exit 1 로 다룹니다.
schemaVersion 판정은 읽기와 쓰기가 같은 함수 하나를 씁니다. schemaVersion 이 플러그인보다 새 설정의 읽기는 두 구현 모두 exit 0 그대로입니다.
같은 브랜치에서 규칙 문서 `docs/architecture/0.4.0/19-error-code-map.md` CLI 출력 규칙 절에 오케스트레이터 결정 세 문장을 넣었습니다.

## 변경 전후

재현은 cycle 6 스크립트 사본을 그대로 쓰고, 대상 SHA 만 워크트리 HEAD 로 바꿨습니다. 전은 main `6a3ae09`, 후는 `71e0bf3` 입니다.

| 기준 | 재현 | 전 (6a3ae09) | 후 (71e0bf3) |
| --- | --- | --- | --- |
| ① | `61-ghenv-content.sh` 손상 12종 × 6명령, node·py 의 rc 와 `✗ <CODE>:` 앞부분 대조 (`compare-61.mjs`) | 72행 중 불일치 **42** | 불일치 **0** |
| ② | `c6a.sh` 의 `settingsbad`·`legacy-corrupt` NEW py 14행 (`compare-c6a.mjs`) | `SETTINGS_CORRUPT` 로 시작 0행, 파서 원문(`Expecting … char`) 14행 | 14행 모두 `✗ SETTINGS_CORRUPT: <경로>`, exit 1, 파서 원문 0 |
| ② | `c6a.sh` NEW 119묶음(상태 × 명령)의 오류 줄 앞머리 코드가 구현 간에 갈리는 묶음 | **14** | **0** |
| ③ | `gh_env.py` 의 `sys.exit("✗`·`stderr.write("✗` 전수 | 22곳 중 설정·lock 오류 18곳, 코드 없음 2곳(152·154행) | 22곳 중 설정·lock 오류 18곳 모두 `✗ [A-Z_]+: ` 형식, 코드 없음 0곳 |
| ④ | schemaVersion -1·`"1"`·`true` 에서 py `plan`·`config get` | rc=0 (6행) | node 와 같이 `SETTINGS_CORRUPT` rc=1 |
| ④ | schema-newer 의 `plan`·`config get` | node·py rc=0 | node·py rc=0 (그대로) |
| ⑤ | `c4d.sh`(3구현 인자 검증·쓰기 범위) | 기준 출력 | 전과 같다 (임시 폴더 이름을 뺀 diff 0줄) |
| ⑤ | `60-ghenv-states.sh` | 기준 출력 | `settings-badjson` 의 py 7행만 코드 없는 문장에서 `✗ SETTINGS_CORRUPT:` 로 바뀌고 나머지는 같다 |

전수 목록의 대상 밖 4곳은 사용법 오류 111·1077행, 실행 실패 799·994행입니다. 이슈 본문의 1061·783·978행이 이번 변경으로 16줄씩 밀린 같은 호출입니다. 목록: [qa7-after/ghenv-x-calls.txt](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/qa7-after/ghenv-x-calls.txt).

원본 출력: [qa7-before/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/qa7-before) · [qa7-after/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/qa7-after). 재현 도구: [tools/qa7/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/tools/qa7) (`run-qa7.sh before|after`).

## 변경 파일

- `skills/gh-setup/scripts/gh_env.py`. `_parse_settings` 의 두 오류를 `SETTINGS_CORRUPT` 로 바꾸고 파서 원문을 뺐습니다. node `JSON.parse` 처럼 NaN·Infinity 를 거부하고, node `readFileSync(…, 'utf8')` 처럼 UTF-8 이 아닌 바이트를 U+FFFD 로 읽습니다. `_schema_version` 을 새로 두어 `read_settings` 와 `write_settings` 가 함께 씁니다. 판정은 node `schemaVersionOf` 와 같습니다(없음·null 은 0, 정수인 실수는 정수). 쓰기 오류 메시지 끝의 받은 값(`: -1`)은 규칙 문서의 "설정 검증 메시지는 받은 값을 보이지 않는다" 에 맞춰 뺐습니다.
- `skills/gh-setup/scripts/gh-env.test.mjs`. 손상 JSON·객체 아님·UTF-8 아님·NaN·Infinity·schemaVersion 3종 × 읽기 명령 4개(사용자 위치·옛 위치)에서 node·python 의 exit·stdout·stderr 가 같고 파일이 바뀌지 않는지 봅니다. schemaVersion 새 형식·1.0·null, 문자열 안 UTF-8 아닌 바이트는 두 구현 모두 exit 0 인지 봅니다. 두 테스트는 수정 전 `gh_env.py` 에서 실패합니다.
- `docs/architecture/0.4.0/19-error-code-map.md`. CLI 출력 규칙 절에 오케스트레이터 결정 세 문장(쉼표 목록 빈 항목, 받은 값 가림 범위, V06① 잘못된 값의 범위)을 넣었습니다.
- `README.md`. `node scripts/platform-table.mjs` 로 플랫폼 표를 `8f3a229` 실측으로 다시 만들었습니다.

## 검증

- `node --test $(git ls-files '*.test.mjs')` (TMPDIR 저장소 밖): 1209건 중 1197 통과, 실패 0, skip 12.
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `node scripts/platform-table.mjs --check` 통과.
- 코드 리뷰(issue-review, 별도 서브에이전트) 2회. 1차는 medium 1(UTF-8 아닌 설정에서 python 만 `UnicodeDecodeError` 스택), low 1(1.0·null·Infinity 테스트 없음)이었고 `8f3a229` 에서 둘 다 고쳤습니다. 2차는 critical·high·medium 0, low 1 입니다. 결과: [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/review.json).
- 재현 HOME 은 모두 scratchpad 아래 임시 폴더였습니다.

## 남은 이슈

- 리뷰 low: 테스트가 옛 위치 설정의 잘못된 schemaVersion 은 건너뜁니다. 그 경우 두 구현 모두 이관 줄 뒤에 새 경로 기준 `SETTINGS_CORRUPT` 한 줄을 내는 것을 리뷰어가 실행으로 확인했습니다. 회귀를 잡는 테스트는 아직 없습니다.
- 완료 기준 마지막 항목(fe-qa cycle 7 재검증)은 독립 QA 몫이라 체크하지 않았습니다.
