## 작업 요약

`issue-version` 이 만드는 0.4.0 릴리즈 노트와 버전 표를 사람이 그대로 쓸 수 있게 고쳤습니다.
QA cycle 1(3887eae)에서 재현된 D51·D52·D53·D47(version) 네 결함을 QA 와 같은 명령으로 재현한 뒤 고쳤고, 같은 명령으로 해소를 확인했습니다.

## 변경 전후

| 전 | 후 |
| --- | --- |
| ![issue-version 재현 출력 - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/347/evidence/before/issue-version-before.webp) | ![issue-version 재현 출력 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/347/evidence/after/issue-version-after.webp) |

빨간 박스는 before·after 에서 같은 명령의 같은 구간입니다. 화면이 없는 CLI 라서 재현 명령의 텍스트 출력을 그대로 렌더했습니다. 원본 텍스트는 `.issue/347/evidence/{before,after}/0*.txt` 에 있습니다.

| 완료 기준 | 전 | 후 |
| --- | ---: | ---: |
| notes v0.4.0 의 "증거 자료 main 반영" 줄 | 103 | **0** |
| `(#N) (#` 번호 중복 줄 | 29 | **0** |
| `--help` 의 파일 수 표기 | 6개 (2곳) | **7개** (2곳) |
| `current`·`bump --dry-run` 값 열 시작 위치 | 39·41 (두 가지) | **41** (한 가지) |
| `set 01.2.3 --dry-run` | `1.2.3` 으로 기록 예정, exit 0 | **거부, exit 2** |
| `set 99999999999999999999.0.0 --dry-run` | `100000000000000000000.0.0`, exit 0 | **거부, exit 2** |

재현 명령(워크트리 루트, 범위 고정): `notes --version v0.4.0 --to 3887eae`, `--help`, `current`, `bump patch --dry-run`, `set 01.2.3 --dry-run`, `set 99999999999999999999.0.0 --dry-run`.
노트 첫 줄은 이제 `v0.3.15 이후 커밋 161건. 증거 미러 커밋 103건은 노트에서 뺐다.` 입니다. 전체 커밋 수는 그대로 세고 뺀 건수를 밝힙니다.

## 원인과 수정

- D51 노이즈: 노트가 `evidence-mirror` 가 만드는 `docs(issue-N): 증거 자료 <브랜치> 반영`·`docs(evidence): <키> 증거 자료 <브랜치> 반영` 커밋을 거르지 않았습니다. 생성기(`tools/shared/issue-common.mjs`)와 같은 두 형식만 정확히 판별해 뺍니다. 비슷하지만 다른 제목(`docs(issue-5): 수동 증거 자료 main 반영`)은 남깁니다.
- D51 번호 중복: 제목 끝 `(#N)` 을 하나만 떼어 `(#220) (#343)` 의 `(#220)` 이 설명에 남았습니다. 끝의 묶음을 모두 떼고, 설명에 이미 있는 번호는 참조 목록에서 뺍니다.
- D52: 도움말의 "6개" 가 하드코딩이었습니다. `VERSION_SOURCES.length` 로 만들어 소스가 늘어도 어긋나지 않습니다.
- D53: `padEnd(36)` 고정폭을 가장 긴 파일명 길이로 바꿨습니다.
- D47(version): `parseSemver` 가 `\d+` 를 `Number` 로 바꿔 값이 달라졌습니다. 선행 0 과 안전 정수 초과 자리를 거부합니다. lock id 쪽 D47 은 W01 이슈 범위라 건드리지 않았습니다.
- 리뷰 반영: 엄격해진 파서 때문에 태그가 없고 파일 버전이 semver 가 아니면 `plan`·`bump` 가 첫 릴리즈(v0.1.0)로 되돌릴 수 있었습니다. 이 경우 `set <버전>` 안내와 함께 exit 3 으로 멈춥니다.
- 리뷰 반영: 설명에 이미 있는 번호를 참조 목록에서 뺄 때 앞쪽 경계도 봅니다. `C#41 바인딩 정리` 같은 설명 때문에 본문 `Closes #41` 참조가 빠지지 않습니다.
- 리뷰 반영: `bumpVersion` 이 올린 결과가 안전 정수를 넘으면 거부합니다. `plan`·`bump` 는 스택 출력 없이 exit 3 으로 멈추고 파일을 쓰지 않습니다.

## 변경 파일

- `skills/issue-version/scripts/issue-version.mjs`: 미러 판별, 번호 병합(앞·뒤 경계), 파일 수·표 폭, semver 검증, 해석 불가 버전 정지, bump 결과 범위 검사
- `skills/issue-version/scripts/issue-version.test.mjs`: 동작 테스트 8건 추가, 1건 보강(각각 고치기 전 코드에서 실패하는 것을 확인)
- `skills/issue-version/references/release-notes.md`: 노트에 싣지 않는 커밋 규칙(뺀 건수는 증거 미러 커밋만 적는다)과 번호 병합 규칙
- `SKILL.md` 는 이미 7개로 맞아 바꾸지 않았습니다.

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`: 903건, 통과 892, 실패 0, skip 11 ([full-regression.log](https://github.com/Mineru98/samsara/blob/main/.issue/347/evidence/after/full-regression.log))
- `sh scripts/check-shared.sh` exit 0, `node scripts/build-phase-capability-bundle.mjs --check` exit 0 (`closure: 92/92 match`, `capability bundle: 3 copies match`)
- `issue-version.test.mjs` 65건 통과. 최종 코드는 80a3a2c
- 코드 리뷰(`issue-review`, 별도 서브에이전트) 3회. 1·2차 지적 medium 1·low 4 중 medium 1·low 3 을 고쳤습니다(나머지 low 1 은 1차와 같은 지적). 최종 리뷰 critical 0 / high 0 / medium 0 / low 2
- 캡처는 저장소 capture.mjs 가 쓰는 playwright 패키지가 이 환경에 없어, 같은 chromium 바이너리를 CDP 로 직접 띄워 webp 로 찍었습니다.

## 남은 이슈

- (low, style) `bumpVersion` 이 중첩 삼항식을 씁니다. 리뷰 규칙 그룹에 어긋나므로 단계별 if 로 바꾸는 편이 낫습니다. 동작에는 영향이 없습니다.
- (low) 엄격해진 `parseSemver` 가 `v01.2.3` 같은 semver 위반 태그를 `pickLatestTag` 후보에서 조용히 뺍니다. 저장소에는 그런 태그가 없습니다. 있다면 더 오래된 태그가 기준이 됩니다.
- 완료 기준 "수정 뒤 독립 QA(fe-qa) 재검증" 은 오케스트레이터가 다음 QA 라운드에서 확인합니다. 이 리포트에서는 체크하지 않습니다.
