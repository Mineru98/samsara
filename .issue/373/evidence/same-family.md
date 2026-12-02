# 같은 계열 전수 목록 (M02)

계열 정의: 자식 프로세스를 띄운 뒤에 신호 처리기를 달아, 그 사이에 온 신호가 기본 동작으로 부모만 끝내고 자식(또는 자식 그룹)을 남기는 코드.

조사 명령(워크트리 루트, 생성 사본 제외):

```bash
git grep -nE "process\.(on|once|addListener|prependListener)\(['\"]SIG|\.on\(name, onSignal" -- ':!*.test.mjs'
git grep -nE "detached: ?true" -- ':!*.test.mjs'
git grep -nE "process\.on\(" -- '*.mjs' ':!*.test.mjs' ':!.issue'
```

| 위치 | 자식 생성 | 신호 처리기 | 판정 |
| --- | --- | --- | --- |
| `tools/shared/worktree-environment.mjs` `runHookCommand` | `spawn('sh', …, { detached: true })` | spawn **뒤**에 SIGINT·SIGTERM·SIGHUP 등록 | **해당**. 이번에 고친다. 사본 `skills/issue-start/scripts/worktree-environment.mjs`·`skills/issue-end/scripts/worktree-environment.mjs` 는 빌드로 재생성 |
| `scripts/benchmark-worktree.mjs` `main` | `run()` 의 `spawn(…, { detached: true })` | 645행 SIGINT·SIGTERM 을 `main` 첫 부분에서 등록. 그 앞의 자식은 `spawnSync`(`sh`, `/usr/bin/time`) 뿐이다 | 해당 없음. 처리기가 모든 detached 자식보다 먼저 선다 |
| `tools/shared/issue-lock.mjs:648`, `tools/shared/issue-journal.mjs:386`, `scripts/probe-worktrunk.mjs:53` | 없음(정리용) | `process.on('exit')` | 해당 없음. 신호 처리기가 아니다 |
| `skills/issue-create/scripts/issue-create.mjs:181` | 없음 | 없음(`signals` 는 판정 신호 배열 이름) | 해당 없음. 검색어 일치일 뿐이다 |
| `.issue/289/evidence/repro.mjs`, `.issue/356/evidence/qa2-repro.mjs` | detached spawn | 없음 | 해당 없음. 과거 증거 재현 스크립트이고 제품 코드가 아니다 |

셸·파이썬 쪽도 `git grep -nE "signal\.signal|import signal|trap " -- '*.py' '*.sh' '*.ps1' ':!.issue'` 로 봤다. `end-tab.sh:22`·`watchdog.sh:96` 은 EXIT 에서 임시 파일만 지우고, `watch-tab.sh:43` 은 ERR 에서 tab 을 닫는다. 자식 그룹을 정리하는 신호 처리기는 없어 해당 없음이다.

결론: 제품 코드에서 이 계열은 `runHookCommand` 한 곳이다.
