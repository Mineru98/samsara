## 작업 요약

개발자와 CI 가 어떤 기계에서 전체 테스트를 돌려도 같은 결과가 나오고 임시 폴더가 쌓이지 않게 했습니다. 0.4.0 QA cycle 1 의 D57·D58·D59 를 테스트 쪽에서 고쳤고, D61 은 플랫폼이 제외를 지원하지 않아 근거와 설치본 크기를 README 에 적었습니다. 제품 코드는 바꾸지 않았습니다.

- D57. `without ajv` 테스트가 "사본에서 ajv 가 안 풀린다" 를 전제로 삼아, TMPDIR 조상에 `node_modules/ajv` 가 있으면 거짓 실패했습니다. 이제 플러그인 사본 안에 불러오면 바로 throw 하는 `node_modules/ajv` 를 심습니다. Node 는 가장 가까운 `node_modules` 를 먼저 쓰므로 조상 환경과 무관하게 "ajv 없이" 가 강제됩니다.
- D58. `tmpdir()` 에 바로 폴더를 만들던 4개 테스트 파일이 파일마다 scratch 폴더 하나를 만들고 `after()` 에서 지웁니다(ontology·issue-merge-resolver·issue-version·watch-tab). verify-distribution 의 잔여는 ontology 테스트에서 나오던 것이라 같이 사라졌습니다.
- D59. `issue-merge-resolve.test.mjs` 가 제품 `resolve` 를 부를 때 `GIT_AUTHOR_*`·`GIT_COMMITTER_*` 를 넘깁니다. resolve 가 merge 커밋을 만들기 때문에 전역 identity 가 없으면 실패하던 부분입니다. identity 가 없을 때 제품 메시지를 고치는 일은 W06(D60) 범위라 손대지 않았습니다.
- D61. Claude Code 공식 문서에는 루트(`"source": "./"`) 플러그인에서 폴더를 빼는 방법이 없습니다(무시 파일, 제외 필드, `.gitignore`·`export-ignore` 반영 모두 없음). README 설치 절에 "설치본에 함께 들어가는 개발 산출물" 을 추가해 근거와 설치본 크기(30MB 중 `assets/` 15MB, `.issue/` 11MB·968개)를 적었습니다.

## 변경 전후

화면 변경이 없어 캡처 대신 같은 측정 스크립트([measure.sh](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/measure.sh))를 수정 전후로 돌렸습니다. 임시 폴더는 /tmp·git 저장소 밖, 조상에 `node_modules` 가 없는 곳에 두었습니다.

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| D57 조상에 가짜 ajv 둔 `without ajv` (regression 04) | fail 1 | **pass 1** |
| D58 `ontology.test.mjs` 단독 뒤 TMPDIR 잔여 (perf 07) | 21 | **0** |
| D58 `verify-distribution.mjs` 뒤 TMPDIR 잔여 (perf 06) | 21 | **0** |
| D58·D59 전체 묶음, 격리 TMPDIR + identity 없는 빈 HOME (perf 08) | pass 880 / fail 4 / skip 11, 잔여 66개·18MB | **pass 884 / fail 0 / skip 11, 잔여 0** |
| D59 `issue-merge-resolve.test.mjs` 단독, 빈 HOME | fail 4 | **pass 4** |
| D61 설치본에 들어가는 `.issue/` 추적 파일 | 968 | 968 (README 에 기록) |

원본: [before/measure.txt](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/before/measure.txt), [after/measure.txt](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/after/measure.txt)

변조 시험도 했습니다. 플러그인 사본에서만 `ajv` 를 부르도록 `validate.mjs` 를 일시 변경하고 조상에 가짜 ajv 를 둔 상태에서 새 테스트가 fail 1 로 잡았고, 원본으로 되돌리면 같은 조건에서 pass 1 이었습니다.

## 변경 파일

- `tools/issue-ontology/ontology.test.mjs` 는 사본 안 ajv 차단과 scratch 정리를 맡습니다.
- `skills/issue-merge/scripts/issue-merge-resolver.test.mjs`, `skills/issue-version/scripts/issue-version.test.mjs`, `skills/herdr-orch/scripts/watch-tab.test.mjs` 는 scratch 폴더와 `after()` 정리를 추가했습니다.
- `skills/issue-merge/scripts/issue-merge-resolve.test.mjs` 는 resolve 호출에 git identity 환경 변수를 넘깁니다.
- `README.md` 는 설치본에 함께 들어가는 개발 산출물 절을 추가했습니다.

## 검증

- 실제 HOME 에서 `node --test $(git ls-files '*.test.mjs')` 895건 중 pass 884, fail 0, skip 11. 실행 뒤 TMPDIR 잔여 0.
- 빈 HOME(`GIT_CONFIG_NOSYSTEM=1`, identity 변수 제거)에서 같은 묶음 pass 884, fail 0, skip 11, 잔여 0.
- `sh scripts/check-shared.sh` 통과(17 sources, 64 copies match). `node scripts/build-phase-capability-bundle.mjs --check` 통과(92/92, 3 copies).
- 코드 리뷰(issue-review, 별도 서브에이전트): critical 0 / high 0 / medium 0 / low 2.
- 완료 기준 6번(독립 fe-qa 재검증)은 이 세션에서 하지 않았습니다. 오케스트레이터의 QA cycle 에서 확인할 항목입니다.

## 남은 이슈

- (리뷰 low) `issue-merge-resolve.test.mjs` 는 identity 만 넘기고 전역 git 설정은 그대로 상속합니다. 전역에 `commit.gpgsign` 이나 hooks 경로가 있으면 여전히 실패할 수 있습니다. 같은 파일의 setup 단계도 전역 설정을 상속하므로 이번 범위 밖으로 두었습니다.
- (리뷰 low) scratch 폴더와 `after()` 정리 패턴이 4개 파일에 반복됩니다. 공통 테스트 헬퍼로 묶을 수 있지만 한 줄 두 개라 추상화하지 않았습니다.
- 설치본에서 `.issue/` 를 실제로 빼려면 플러그인을 하위 폴더로 옮기는 구조 변경이 필요합니다. 별도 결정 사항입니다.
