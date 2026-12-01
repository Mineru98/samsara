관련 이슈: [#264 배포 형태·보안 통합 검증(GIT-34)](https://github.com/Mineru98/samsara/issues/264) (통합 테스트 뒤 close)
함께 해결: [#321 실행 명령 실패 출력에서 외부 CLI 오류의 토큰 가리기](https://github.com/Mineru98/samsara/issues/321) (통합 테스트 뒤 close)

## Why

설치본(플러그인 캐시·스킬 단독)에서 스크립트·ontology guard·hook 이 실제로 동작하는지와 0.4.0 의 기록·출력·실행 경계가 보안 요구를 지키는지를, 릴리즈 전에 한 번에 다시 돌릴 수 있는 검사로 확인한다. 설치본에서 guard 가 꺼져 있던 R-01 이 늦게 드러난 것은 이런 검사가 없었기 때문이다.

## 변경 내용

- `scripts/verify-distribution.mjs`(신규). `git archive HEAD` 로 만든 플러그인 캐시 사본과 스킬 단독 사본에서 매니페스트 버전·경로, 공통 모듈 drift, 번들, import 폐쇄·실제 로드, ontology guard, SessionStart hook, 보안 테스트 9개 파일을 검사한다. 항목마다 pass·fail·not-run 과 설계 26.2 T 번호를 내고, fail 이 있으면 exit 1. `--plugin <dir>` 로 설치된 폴더를 바꾸지 않고 검사한다.
- `tools/shared/issue-lock.mjs`. lock 디렉터리·파일이 symlink 거나 다른 사용자 소유면 `LOCK_UNSAFE_PATH`(T37).
- `tools/shared/commit-check.mjs`. `.gitattributes` 로 binary 처리한 텍스트 파일도 secret 검사(T17). binary 는 파일별로 다시 읽고, NUL 이 있거나 출력 한도를 넘는 파일만 `notScanned`.
- `skills/issue-merge/scripts/issue-merge.mjs`. 같은 승인 레코드를 다시 써도 merge(`PR_NOT_OPEN`)·close(`alreadyClosed`, 이 저장소가 닫은 Journal 기록이 있을 때만)를 되풀이하지 않는다(T43).
- `tools/shared/issue-redact.mjs`(신규, #321). 가림 규칙을 한 곳으로 모아 Journal, 공통 `fail()`, issue-merge 실행 명령(merge 실패, resolve abort·push, cleanup 실패 사유, preflight 오류) 출력이 같이 쓴다.
- 테스트. `scripts/security-secrets.test.mjs`(신규, merge 출력 포함 누출 검사), `scripts/verify-distribution.test.mjs`(신규), lock·commit-check·merge guard 테스트 추가. 가짜 gh 가 `state` 를 빼던 테스트 3개에 `state: OPEN` 을 넣었다.
- 문서. `docs/architecture/0.4.0/14-security-packaging-validation.md`(결과표·강제 범위·신뢰 경계, #219·#220 이 옮겨 씀), `11-adr.md` lock 계약, `13` Phase 4, 색인, `skills/issue-merge/references/verify-and-close.md`.
- 생성물. 공통 모듈 사본(16 sources, 60 copies), `skills/*/contracts/issue-phase-capability-bundle-v1.json`.

## 검증

- 전체 `*.test.mjs` 674건 중 667 통과, 0 실패, 7 skip(기존 1건, 실제 `wt` 가 있어야 도는 #210 Worktrunk 테스트 6건).
- `sh scripts/check-shared.sh` 60개 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` 일치.
- `node scripts/verify-distribution.mjs` 10 pass / 0 fail / 3 not-run(T40 실제 설치·다른 플랫폼, T49 #211). 설치된 v0.3.15 는 guard-plugin 을 포함해 7 fail(R-01 이 드러남).
- 새 테스트를 수정 전 코드에 대면 결함을 겨냥한 테스트가 실패한다(lock symlink 3, secret 우회 1, 승인 재사용 2, #321 1).
- `issue-end commit-check`: secret `clean-within-scanner-scope`. 이슈 본문의 영향 범위가 추정만 있어 27개 경로(공통 모듈 원본·사본, issue-merge 스크립트, 생성 번들)가 `unknown`·`configuration` 으로 분류됐다. 모두 이 이슈와 #321 작업과 그 빌드 산출물이며, 사용자 확인 뒤 진행했다.
- 코드 리뷰(`issue-review`) 최종 `415a3d4`: critical 0 / high 0 / medium 0 / low 3.

## 증거

[전후 리포트](https://github.com/Mineru98/samsara/issues/264#issuecomment-7295134564), [close 회귀 보충](https://github.com/Mineru98/samsara/issues/264#issuecomment-7295204218), [#321 보충](https://github.com/Mineru98/samsara/issues/264#issuecomment-7295382810), [#321 완료 기준 대조](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/after/issue-321.md)
