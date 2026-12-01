## 작업 요약

개발자와 CI 가 어떤 기계, 어떤 임시 경로에서 전체 테스트를 돌려도 결과가 같고 임시 폴더가 쌓이지 않게 했습니다. 0.4.0 QA cycle 1 의 D57·D58·D59·D62 를 고쳤고, D61 은 플랫폼이 제외를 지원하지 않아 근거와 설치본 크기를 README 에 적었습니다. 제품 코드 변경은 D62 원인이던 두 곳뿐입니다.

- D57. `without ajv` 테스트가 "사본에서 ajv 가 안 풀린다" 를 전제로 삼아, TMPDIR 조상에 `node_modules/ajv` 가 있으면 거짓 실패했습니다. 이제 플러그인 사본 안에 불러오면 바로 throw 하는 `node_modules/ajv` 를 심습니다. Node 는 가장 가까운 `node_modules` 를 먼저 쓰므로 조상 환경과 무관하게 "ajv 없이" 가 강제됩니다.
- D58. `tmpdir()` 에 바로 폴더를 만들던 테스트 5개 파일이 파일마다 scratch 폴더 하나를 만들고 `after()` 에서 지웁니다(ontology·issue-merge-resolver·issue-merge-resolve·issue-version·watch-tab). resolve 테스트는 setup 도중 실패해도 폴더가 남지 않습니다. verify-distribution 의 잔여는 ontology 테스트에서 나오던 것이라 같이 사라졌습니다.
- D59. resolve·resolver·issue-version·ontology 테스트는 프로세스 시작 때 상속된 `GIT_CONFIG_PARAMETERS`·`GIT_CONFIG_COUNT/KEY_n/VALUE_n`·`GIT_DIR`·`GIT_WORK_TREE` 를 지우고 `GIT_CONFIG_GLOBAL=/dev/null`·`GIT_CONFIG_NOSYSTEM=1` 을 둡니다. resolve 테스트는 git identity 도 넘깁니다. 전역 identity 가 없거나 전역에 `commit.gpgsign=true`·`core.hooksPath` 가 있어도 결과가 같습니다. identity 가 없을 때 제품 메시지를 고치는 일은 W06(D60) 범위라 손대지 않았습니다.
- D62. 세 곳을 고쳤습니다.
  - 테스트 6개 파일이 `GIT_CEILING_DIRECTORIES=tmpdir()` 로 임시 저장소가 바깥 저장소를 찾지 못하게 합니다.
  - `scripts/verify-distribution.mjs` 는 `GIT_*` 를 지운 격리 환경에 `GIT_CEILING_DIRECTORIES=<작업 폴더>` 를 넣습니다. 그래서 hook 이 바깥 저장소를 보고 `git worktree list` 를 부르지 않습니다.
  - `issue-merge inventory` 는 보조 트리를 `path.includes('.issue/merge/')` 로 걸러, 저장소 밖 경로(TMPDIR)에 `.issue/merge/` 가 들어 있기만 해도 모든 워크트리를 버렸습니다. 이제 이 저장소의 각 체크아웃 아래 `.issue/merge` 만 보조 트리로 봅니다. 판정은 기존 `isWithin` 으로 하며 Windows 의 `C:/` 경로와 대소문자도 같이 처리합니다. 이 동작을 고정하는 회귀 테스트를 `issue-merge-ci.test.mjs` 에 더했습니다.
- D61. Claude Code 공식 문서에는 루트(`"source": "./"`) 플러그인에서 폴더를 빼는 방법이 없습니다(무시 파일, 제외 필드, `.gitignore`·`export-ignore` 반영 모두 없음). README 설치 절에 "설치본에 함께 들어가는 개발 산출물" 을 추가해 근거와 설치본 크기(30MB 중 `assets/` 15MB, `.issue/` 11MB·968개)를 적었습니다.

## 변경 전후

화면 변경이 없어 캡처 대신 같은 측정 스크립트를 수정 전후로 돌렸습니다. 임시 폴더는 /tmp·git 저장소 밖, 조상에 `node_modules` 가 없는 곳에 두었습니다.

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| D57 조상에 가짜 ajv 둔 `without ajv` (regression 04) | fail 1 | **pass 1** |
| D58 `ontology.test.mjs` 단독 뒤 TMPDIR 잔여 (perf 07) | 21 | **0** |
| D58 `verify-distribution.mjs` 뒤 TMPDIR 잔여 (perf 06) | 21 | **0** |
| D58·D59 전체 묶음, 격리 TMPDIR + identity 없는 빈 HOME (perf 08) | pass 880 / fail 4 / skip 11, 잔여 66개·18MB | **pass 885 / fail 0 / skip 11, 잔여 0** |
| D59 `issue-merge-resolve.test.mjs` 단독, 빈 HOME | fail 4 | **pass 4** |
| D59 같은 파일, 전역에 `commit.gpgsign=true`·실패하는 `core.hooksPath` 를 둔 임시 HOME | fail 4, 잔여 3 | **pass 4, 잔여 0** |
| resolve 테스트 setup 의 commit 을 가짜 git 으로 일부러 실패시킨 뒤 잔여 | 3 | **0** |
| D62 TMPDIR 을 다른 git 저장소의 `.issue/merge/1/test-tmp` 에 둔 전체 묶음 | pass 874 / fail 10 | **pass 885 / fail 0, 잔여 0** |
| D61 설치본에 들어가는 `.issue/` 추적 파일 | 968 | 976 (이번 증거 포함, README 에 기록) |

원본과 재현 스크립트는 아래와 같습니다.

- 기본 측정: [measure.sh](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/measure.sh), [before](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/before/measure.txt), [after](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/after/measure.txt)
- 적대적 전역 git 설정의 resolve 테스트: [hostile-git.sh](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/hostile-git.sh), [before](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/before/hostile-git.txt), [after](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/after/hostile-git.txt)
- setup 강제 실패: [setup-fail.sh](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/setup-fail.sh), [before](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/before/setup-fail.txt), [after](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/after/setup-fail.txt)
- D62 상위 저장소 안 TMPDIR: [repo-local-tmpdir.sh](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/repo-local-tmpdir.sh), [before](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/before/repo-local-tmpdir.txt), [after](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/after/repo-local-tmpdir.txt)
- 적대적 전역 설정 전체 묶음(남은 이슈 참고): [hostile-suite.sh](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/hostile-suite.sh), [before](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/before/hostile-suite.txt), [after](https://github.com/Mineru98/samsara/blob/main/.issue/348/evidence/after/hostile-suite.txt)

변조 시험으로 새 검사가 실제로 실패를 잡는지 확인했습니다.

- D57. 플러그인 사본에서만 `ajv` 를 부르도록 `validate.mjs` 를 일시 변경했습니다. 조상에 가짜 ajv 를 둔 상태에서 새 테스트가 fail 1 로 잡았고, 원본으로 되돌리면 pass 1 이었습니다.
- D62. inventory 판정을 옛 문자열 포함 방식으로 바꾸면 새 회귀 테스트가 fail 1 이었습니다. 주 체크아웃만 보게 바꿔도, 아무것도 빼지 않게 바꿔도 각각 fail 1 이었습니다.

## 변경 파일

- `tools/issue-ontology/ontology.test.mjs` 는 사본 안 ajv 차단, scratch 정리, git 환경 격리를 맡습니다.
- `skills/issue-merge/scripts/issue-merge-resolve.test.mjs` 는 scratch 정리, git 환경 격리, identity 를 맡습니다.
- `skills/issue-merge/scripts/issue-merge-resolver.test.mjs`, `skills/issue-version/scripts/issue-version.test.mjs` 는 scratch 정리와 git 환경 격리를 추가했습니다.
- `skills/herdr-orch/scripts/watch-tab.test.mjs` 는 scratch 정리를 추가했습니다.
- `scripts/verify-distribution.test.mjs`, `skills/issue-merge/scripts/issue-merge-ci.test.mjs`, `skills/issue-start/scripts/issue-observe.test.mjs`, `skills/issue-start/scripts/issue-start-base.test.mjs`, `skills/issue-start/scripts/worktree-provider.test.mjs`, `tools/shared/issue-lock.test.mjs` 는 `GIT_CEILING_DIRECTORIES` 를 추가했고, ci 테스트에는 inventory 회귀 테스트를 더했습니다.
- `skills/issue-merge/scripts/issue-merge.mjs` 는 inventory 보조 트리 판정을 고쳤습니다. 폐쇄 대상이라 `skills/*/contracts/issue-phase-capability-bundle-v1.json` 3개를 빌드로 재생성했습니다.
- `scripts/verify-distribution.mjs` 는 격리 환경에 `GIT_CEILING_DIRECTORIES` 를 넣습니다.
- `README.md` 는 설치본에 함께 들어가는 개발 산출물 절을 추가했습니다.

## 검증

- 실제 HOME 에서 `node --test $(git ls-files '*.test.mjs')` 896건 중 pass 885, fail 0, skip 11. 실행 뒤 TMPDIR 잔여 0.
- 빈 HOME(`GIT_CONFIG_NOSYSTEM=1`, identity 변수 제거)과 상위 git 저장소 안 TMPDIR 에서도 같은 묶음이 각각 pass 885, fail 0, skip 11, 잔여 0.
- `sh scripts/check-shared.sh` 통과(17 sources, 64 copies match). `node scripts/build-phase-capability-bundle.mjs --check` 통과(92/92, 3 copies).
- 코드 리뷰(issue-review, 별도 서브에이전트, 최종 `73356cd` 기준): critical 0 / high 0 / medium 0 / low 1. 앞선 리뷰가 낸 medium 2건은 고쳤습니다. 하나는 Windows 경로에서 보조 트리가 후보로 새는 문제, 다른 하나는 linked worktree 에서 만든 보조 트리가 후보로 새는 문제였습니다.
- 완료 기준 6번(독립 fe-qa 재검증)은 이 세션에서 하지 않았습니다. 오케스트레이터의 QA cycle 에서 확인할 항목입니다.

## 남은 이슈

- (범위 밖, 오케스트레이터가 다음 배치로 등록 예정) 전역에 `commit.gpgsign=true`·`tag.gpgSign=true`·실패하는 `core.hooksPath` 를 둔 임시 HOME 에서 전체 묶음은 아직 실패합니다. 다른 24개 테스트 파일이 전역 git 설정을 그대로 읽기 때문입니다. 수정 전에는 885건 중 fail 332, 잔여 147 이었고, 지금은 886건 중 fail 305, 잔여 148 입니다. 이번에 격리한 4개 파일은 실패 목록에서 빠졌습니다. 늘어난 1건은 격리 대상이 아닌 \`issue-merge-ci.test.mjs\` 에 더한 회귀 테스트입니다.
- (리뷰 low) 4개 파일이 지우는 git 환경 변수는 지시된 목록뿐이라 `GIT_INDEX_FILE`·`GIT_OBJECT_DIRECTORY`·`GIT_COMMON_DIR` 등은 남습니다. git hook 안에서 테스트를 돌리면 영향을 받을 수 있습니다.
- (리뷰 medium, 앞선 회차) `issue-merge-resolver.test.mjs` 의 일부 호출은 `PATH`·`HOME` 만 넘겨, 시스템 git 설정(`/etc/gitconfig`)을 여전히 읽습니다. 이 기계에서는 재현하지 못했습니다.
- (리뷰 low, 앞선 회차) `issue-merge-ci.test.mjs` 의 `setup()` 은 도중에 실패하면 임시 폴더가 남을 수 있습니다. 정상 실행 뒤 잔여는 0 입니다.
- 공통 테스트 헬퍼로 묶는 일은 오케스트레이터 결정에 따라 하지 않았습니다.
- 설치본에서 `.issue/` 를 실제로 빼려면 플러그인을 하위 폴더로 옮기는 구조 변경이 필요합니다. 별도 결정 사항입니다.
