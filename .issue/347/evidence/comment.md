## 작업 요약

QA cycle 2 V02(E03)를 고쳤습니다. `parseSemver` 가 입력을 `trim()` 한 뒤 검사해서 `set "1.2.3 "`·`set " 1.2.3"` 이 exit 0 으로 받아들여지고 실제 버전 파일까지 바뀌었습니다. trim 을 없애 받은 문자열이 정확히 `X.Y.Z`/`vX.Y.Z` 일 때만 통과시킵니다. 같은 파서를 쓰는 `pr`·`release` 인자도 함께 엄격해집니다.

`01.2.3` 과 `99999999999999999999.0.0` 은 이전 PR(80a3a2c)로 최신 main(68bd973)에서 이미 exit 2 였습니다. QA 의 `s22-version-edge.sh` 는 cycle 1 커밋 3887eae 를 하드코딩해 체크아웃하므로 그 두 행은 옛 코드를 잰 결과입니다. 그래서 같은 set 구간을 최신 코드 클론에서 다시 돌렸습니다(HOME 은 임시 폴더).

## 변경 전후

| 전 | 후 |
| --- | --- |
| ![set 엄격 검증 - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/347/evidence/before/set-edge.webp) | ![set 엄격 검증 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/347/evidence/after/set-edge.webp) |

빨간 박스가 앞뒤 공백 값 행입니다. 전에는 `rc=0` 이고 실제 set 에서 `files=CHANGED` 였습니다. 후에는 dry-run·실제 모두 `rc=2 files=unchanged` 입니다. `01.2.3`·20자리 값은 전후 모두 거부되고, `set 1.2.3`·`set v1.2.3`·`bump patch` 정상 경로는 그대로입니다. 원본 출력은 `.issue/347/evidence/before/set-edge.txt`, `after/set-edge.txt` 입니다.

## 변경 파일

- `skills/issue-version/scripts/issue-version.mjs`: `parseSemver` 에서 `trim()` 제거
- `skills/issue-version/scripts/issue-version.test.mjs`: 공백 값 단위 검사 추가, `set` 거부 테스트를 `01.2.3`·20자리·앞뒤 공백 × dry-run/실제 실행으로 넓히고 버전 파일 불변 확인

## 검증

- 새 테스트 2건은 수정 전 코드에서 실패, 수정 후 통과(`issue-version.test.mjs` 66/66)
- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR=~/.cache): tests 1058, pass 1046, fail 0, skipped 12
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `node scripts/platform-table.mjs --check` 모두 exit 0 (표 영향 없어 재생성 불필요)
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 0 / low 1

## 남은 이슈

- (리뷰 low) JSON 매니페스트 값이 `"1.2.3 "` 처럼 공백을 품으면 이제 `unparseable` 로 판정돼 `plan`/`bump` 가 멈추고 `set` 을 안내합니다. 의도한 동작이지만 이를 고정하는 테스트는 없습니다.
- QA `s22-version-edge.sh` 가 3887eae 를 하드코딩해 cycle 3 에서 그대로 돌리면 옛 코드를 잽니다. 재검증 때 체크아웃 커밋을 최신 SHA 로 바꿔야 합니다.
- fe-qa cycle 3 재검증은 오케스트레이터 몫이라 체크하지 않았습니다.
