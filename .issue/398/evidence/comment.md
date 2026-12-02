## 작업 요약

`gh_env.py` 가 `gh` 를 dict 로, `downloaders`·`terminals`·`packageManagers` 를 목록으로 가정하고 읽어 다른 타입이면 Traceback 으로 죽었습니다. `packageManagers` 가 `5`·`true`·`{}` 이면 `plan --os macos` 에서 node 도 `managers.includes is not a function` 으로 죽었습니다.
#397 의 `platform_of` 를 `setting_of(settings, key, kind)` 로 일반화해 기대 타입이 아니면 기본값(`{}`, `[]`)으로 읽게 했습니다. node 도 목록 키 읽기 4곳을 `Array.isArray` 로 같은 규칙에 맞췄습니다.

## 변경 전후

화면이 없는 CLI 수정이라 캡처 대신 재현 출력을 남겼습니다. 같은 스크립트로 node·python·sh 폴백 × `plan`·`plan --os macos`·`detect`·`status` × 4개 키 × 7가지 값(`"x"`, `5`, `true`, `["x"]`, `[]`, `null`, `{}`)을 격리 HOME 에서 실행했습니다.

| 지표 | 전 | 후 |
| --- | ---: | ---: |
| python exit≠0 조합 (112개 중) | 26 | **0** |
| python Traceback 포함 조합 | 26 | **0** |
| node·python·sh exit 불일치 조합 | 27 | **0** |
| plan `대상:` 줄 node·python 불일치 | 5 | **0** |

sh 폴백은 `--os` 를 받지 않고 직접 감지하므로 `대상:` 비교에서 뺐고 exit 만 비교했습니다.

원본: `.issue/398/evidence/before/repro.txt`, `.issue/398/evidence/after/repro.txt`, 스크립트 `.issue/398/evidence/repro.mjs`

## 변경 파일

- `skills/gh-setup/scripts/gh_env.py`: `platform_of` 를 `setting_of` 로 일반화, `plan_context`·`cmd_login`·`emit` 의 읽기 지점 교체
- `skills/gh-setup/scripts/gh-env.mjs`: `listSetting` 추가, `planContext`·`emit` 의 목록 키 읽기 교체
- `skills/gh-setup/scripts/gh-env.test.mjs`: #398 테스트 추가. 테스트 커밋(9cb8d16)만 있는 상태에서 실패, 수정 커밋(13a4df1) 뒤 통과 확인

## 검증

- `node --test $(git ls-files '*.test.mjs')`: tests 1216, pass 1204, fail 0, skipped 12
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`: exit 0
- `node scripts/platform-table.mjs --check`: exit 1. main(7ac9b3e)에서도 같은 사유(README 측정표의 코드 트리 해시가 HEAD 와 다름)로 exit 1 이라 이번 변경과 무관합니다
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 1 / low 2

## 남은 이슈

- 리뷰 medium·low 3건은 모두 목록 값의 원소 타입이 어긋난 경우(`[5]`, `[null]`)입니다. `downloaders:[5]` 에서 python `detect` 가 `TypeError` 로 exit 1 인 것을 직접 재현했습니다. 이번 diff 가 건드리지 않은 경로라 [#405](https://github.com/Mineru98/samsara/issues/405)(version:0.4.2)로 분리했습니다.
- 문자열 목록 값(`"downloaders":"wget"`)은 수정 전 두 구현 모두 첫 글자(`w`)를 다운로더로 읽었습니다. 이제 두 구현 모두 기본값 `curl` 로 읽습니다.
