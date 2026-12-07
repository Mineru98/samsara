## 검증 요약

현재 Codex에서 실제 resolver가 격리 사전 점검을 통과한 뒤 모델 응답을 받았다. 인증된 임시 환경에서 일곱 단독 설치 역할에 각각의 과제를 요청해 응답 발췌를 얻었고 설정 로딩을 진단 표식으로 추가 대조했다. 구버전 resolver의 격리 분기와 변경 없는 원본 역할의 직접 로딩 이벤트는 확인하지 못했다.

## 실행 환경과 결과

- Ubuntu 24.04.5 LTS, Linux 7.0.0-1019-nvidia aarch64, bubblewrap 0.9.0, codex-cli 0.174.0.
- 이전에는 `kernel.apparmor_restrict_unprivileged_userns=1`에서 `bwrap --unshare-net --ro-bind / / true`가 `RTM_NEWADDR: Operation not permitted`로 실패했다. 사용자가 해당 값을 0으로 변경한 뒤 같은 명령은 exit 0이었다. 이 대조는 AppArmor 설정이 원인이었음을 뒷받침하나 다른 동시 변경은 통제하지 않았다. 비식별화된 기록: `before/environment.txt`, `after/environment-local.txt`.
- 현재 버전의 실제 resolver는 exit 0과 `ok: true`를 반환하고 모델 응답 `OK`를 받았다. 파일 변경을 금지한 과제라 실제 충돌 해소나 샌드박스 내 파일 쓰기는 증명하지 않는다. 원본과 명령: `after/resolver-current-stdout.txt`, `after/resolver-current-model-output.txt`, `after/resolver-commands.txt`.
- 구버전 0.130.0은 기존 설정의 `service_tier = default`를 해석하지 못했고, 빈 독립 설정에서는 필요한 `sol` 모델 계열을 찾지 못해 두 번 모두 resolver의 격리 분기에 도달하지 못했다. 구버전 `codex sandbox linux ... -- true`를 별도로 실행한 결과 exit 0이었지만 resolver 분기 성공의 증거는 아니다. 비식별화된 기록: `after/resolver-legacy-stdout.txt`, `after/resolver-legacy-cleanhome-commands.txt` 및 관련 출력.
- 각각 분리된 임시 HOME·CODEX_HOME과 저장소에서 사용자 승인에 따라 인증 파일만 복사해 일곱 역할의 지침을 각각 등록하고 역할별 과제를 두 차례 요청했다. 모든 상위 실행이 exit 0이었고 비식별 응답 발췌와 이벤트 요약을 남겼다(`after/roles-authenticated-results.txt`, `after/roles-authenticated-retry.txt`). CLI 이벤트에는 `wait`만 관찰되어 변경 없는 원본 역할의 직접 spawn·로딩은 입증되지 않았다. Yamato의 합성 충돌 해소는 양쪽 내용을 보존했으나 실제 MERGE_HEAD가 없었다.
- 별도 대조에서 원본 지침 뒤에 진단 표식을 추가해 등록하자 일곱 역할 모두 응답에서 표식이 관측됐다. Shikamaru는 첫 시도에서 표식이 없었고 별도 재시도에서 관측됐다. 이는 역할 설정 로딩을 뒷받침하지만 원본 그대로의 실행이나 직접 spawn 이벤트를 증명하지 않는다(`after/roles-authenticated-canary.txt`, `after/roles-authenticated-canary-analyst-retry.txt`).
- 마지막 추가 시도는 수정하지 않은 지침을 역할별로 각각 한 번 등록하고 `codex exec --json`으로 실행했다. 상위 실행 7건은 모두 exit 0이었으나 관찰된 협업 이벤트는 `wait`뿐이어서 직접 spawn·로딩은 확인하지 못했다. 마지막 시도의 일곱 임시 인증 홈은 삭제 후 각각 `Path.exists(...) → false`로 확인했으며 비식별 기록은 `after/roles-final-events.txt`에 있다. 기존 실험의 삭제 후 독립 확인 로그는 보존되지 않았다. 인증 내용과 역할 실험의 전체 원본 로그는 보존하지 않았다.

| 역할 | 마지막 상위 실행 | 관찰된 응답 요약 | 진단 표식 대조 |
| --- | --- | --- | --- |
| issue-create/neji-verifier | exit 0 | backend 언급 | 표식 관측 |
| issue-start/neji-verifier | exit 0 | 위임 언급 | 표식 관측 |
| issue-end/neji-verifier | exit 0 | incomplete 언급 | 표식 관측 |
| issue-merge/neji-verifier | exit 0 | 기록된 분류 키워드 없음 | 표식 관측 |
| issue-merge/shikamaru-merge-analyst | exit 0 | hold/block 언급 | 재시도에서 표식 관측 |
| issue-merge/itachi-merge-critic | exit 0 | verdict 및 hold/block 언급 | 표식 관측 |
| issue-merge/yamato-merge-resolver | exit 0 | 합성 충돌 양쪽 내용 보존 | 표식 관측 |

표의 응답 요약은 상위 실행의 비식별 메타데이터이며 실제 자식 역할이 해당 응답을 만들었다는 증거는 아니다. 표식은 진단 문구를 추가한 별도 실험의 결과다. 이전 빈 인증 환경의 401과 중첩 격리 실패는 과거 시점 자료인 `after/roles-summary.txt`에 남겼다.
- resolver 자동 테스트는 26개 통과, 0개 실패했다. 원본: `after/test-local.txt`. 모의 테스트는 실제 모델 실행을 대신하지 않는다.

## 리뷰

소스 변경이 없어 코드 리뷰 대상은 0개이며 `skipped-with-reason`이다. 2026-12-07 15:45:17 KST 기준 독립 검토는 당시 역할 미검증과 게시 전 식별 정보 점검 필요를 지적했다(`independent-evidence-review.md`). 그 이후 인증된 독립 실행과 비식별화를 수행했다. 검토자는 원본의 실행을 재현하지 않았다.

## 남은 이슈

- 변경 없는 원본 역할의 실제 spawn·자동 로딩은 직접 이벤트로 확인하지 못했다. 진단 표식 대조의 한계는 위와 같다.
- 구버전 resolver의 실제 격리 명령 분기는 확인하지 못했다. 모델 목록과 설정의 호환성 문제를 구분해야 한다.
- 새 제품 결함을 입증하지 못해 후속 이슈는 만들지 않았다.
