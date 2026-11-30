## 작업 요약

Jira 는 볼 권한이 없는 이슈에도 없는 이슈와 같은 404(`Issue does not exist or you do not have permission to see it.`)를 줍니다. 그래서 `issueLookup` 이 404 를 바로 missing 으로 보지 않게 했습니다.
404 가 오면 `GET /rest/api/3/project/<KEY>/securitylevel` 을 한 번 더 봅니다. 이 조회가 실패하거나 보이는 security level 이 있으면 조회 실패(unknown)로, level 이 없으면 missing 으로 둡니다.
unknown 은 기존 규칙대로 완료로 보지 않고 `issue-create` 에서 `DEPENDENCY_CHECK=incomplete` 경고가 됩니다.

## 변경 전후

이미지 대신 분류 결과를 비교합니다. backend 성격의 변경이라 화면 캡처는 없습니다. 같은 재현 스크립트를 수정 전후 코드에 돌렸습니다. 이 스크립트는 PATH 앞에 둔 가짜 curl 로 Jira 응답을 흉내 냅니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| 숨겨진 이슈 (보이는 security level 있음, ACME-7) | missing | **unknown** |
| 프로젝트 security level 조회도 404 (ACME-7) | missing | **unknown** |
| 없는 키 (level 없음, ACME-999) | missing | missing |

원본은 [before](https://github.com/Mineru98/samsara/blob/main/.issue/282/evidence/before/jira-lookup.txt) · [after](https://github.com/Mineru98/samsara/blob/main/.issue/282/evidence/after/jira-lookup.txt) 입니다. 재현 도구는 `.issue/282/evidence/repro/` 에 있고, `PATH=<repro>:$PATH node repro.mjs <저장소 루트>` 로 다시 돌릴 수 있습니다.

## 변경 파일

- `tools/shared/issue-tracker.mjs`: Jira `issueLookup` 의 404 분류를 바꿨습니다.
- `skills/{issue-create,issue-end,issue-merge,issue-start}/scripts/issue-tracker.mjs`: `build-shared-modules.mjs` 로 만든 사본입니다.
- `skills/issue-{start,end,merge}/contracts/issue-phase-capability-bundle-v1.json`: `build-phase-capability-bundle.mjs` 로 해시를 다시 계산했습니다.
- `skills/issue-create/scripts/issue-tracker-jira.test.mjs`: 가짜 curl 을 쓰는 새 테스트 4개입니다. 이 중 2개는 수정 전 코드에서 실패하는 것을 확인했습니다.

## 검증

- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs` 실행 결과 290개가 모두 통과했습니다.
- `node scripts/build-shared-modules.mjs --check` 결과 사본 32개가 일치합니다. `node scripts/build-phase-capability-bundle.mjs --check` 결과 closure 55/55 가 일치합니다.
- 코드 리뷰는 두 번 했습니다. 1차에서는 high 1 / medium 1 / low 2 가 나왔습니다. low 2건은 고쳤고, high 와 medium 은 아래 한계로 남기기로 사용자가 결정했습니다. 2차에서는 high 0 / medium 0 / low 2 가 나왔습니다.
- **실제 Jira 로는 재현하지 못했습니다.** 이 환경의 트래커는 GitHub 이고 쓸 수 있는 Jira 인스턴스가 없습니다. 판정은 Jira Cloud REST v3 문서의 동작을 기준으로 했습니다.

## 남은 이슈

- 사용자가 security scheme 의 어떤 level 에도 속하지 않으면 `securitylevel` 이 빈 목록을 줍니다. 이때는 숨겨진 이슈가 여전히 missing 으로 분류됩니다. 관리자 권한 없이는 이 경우를 없는 이슈와 가를 API 가 없어 한계로 둡니다. 코드 주석에도 적었습니다.
- 보이는 level 이 있는 프로젝트에서는 정말 없는 키도 unknown(경고)이 됩니다. "못 가르면 unknown" 요구사항에 따른 동작입니다.
- 리뷰 low 지적 2건이 남았습니다. 하나는 이 동작을 주석에 한 줄 더 적자는 제안입니다. 다른 하나는 404 가 날 때마다 같은 프로젝트의 `securitylevel` 을 다시 부른다는 것으로, 캐시하면 줄일 수 있습니다. 둘 다 완료 기준과 무관합니다.
