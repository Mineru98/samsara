## 작업 요약

추적 이슈 번호(`--issues`·`issues.txt`) 중 GitHub 에 없는 번호는 이제 `없음(not found)` 으로 표시만 하고, 조회 오류·미해결로 세지 않습니다. 그래서 없는 번호가 섞여 있어도 나머지 조건이 맞으면 배치 완료가 선언됩니다.
issues.txt 동적 테스트에는 대기 제한 시간과 자식 종료를 두었고, issues.txt 파싱 경계 사례 테스트를 더했습니다.

## 변경 전후

재현 조건은 이렇습니다. stub gh 로 #850 은 닫힘, #999 는 not found 입니다. 릴리즈는 있고 PR·워크트리는 없습니다. `--issues 850,999 --rounds 3` 로 실행합니다. 재현 스크립트는 [repro-missing.sh](https://github.com/Mineru98/samsara/blob/main/.issue/239/evidence/repro-missing.sh) 입니다.

| 항목 | 전 | 후 |
| --- | --- | --- |
| DONE 파일 | 없음 | **생성됨** |
| 조회 오류 줄 | `이슈 #999 상태, 이슈 #999 본문` | **없음** |
| 추적 이슈 표시 | `#850 닫힘 · #999 조회 실패` | `#850 닫힘 · #999 없음(not found)` |
| 미해결 이슈 | `#999` | **없음** |
| watchdog.test.mjs | 6 pass / 0 fail | 8 pass / 0 fail |

원본은 [before/repro-missing.txt](https://github.com/Mineru98/samsara/blob/main/.issue/239/evidence/before/repro-missing.txt), [after/repro-missing.txt](https://github.com/Mineru98/samsara/blob/main/.issue/239/evidence/after/repro-missing.txt), [before/test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/239/evidence/before/test.txt), [after/test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/239/evidence/after/test.txt) 입니다.

새 테스트가 실제 결함을 잡는지는 결함을 넣어 확인했습니다. 결과는 [after/fault-injection.txt](https://github.com/Mineru98/samsara/blob/main/.issue/239/evidence/after/fault-injection.txt) 에 있습니다.

| 결함 | 결과 |
| --- | ---: |
| 원래 watchdog.sh | not found 테스트만 실패 (나머지 7개 통과) |
| 스크립트가 바로 `exit 1` | 0초 만에 실패 (`status.txt 를 쓰기 전에 스크립트가 끝남`) |
| 스크립트가 status.txt 없이 멈춤 | 21초 만에 실패 (`status.txt 대기 시간 초과`), 남은 자식 0개 |

화면 변경이 없는 셸 스크립트라 캡처 대신 실행 결과를 남겼습니다.

## 변경 파일

- `skills/issue-watch/scripts/watchdog.sh`. 상태 조회 stderr 의 `Could not resolve to an issue` 를 not found 로 보고 `MISSING` 으로 둡니다. 그 밖의 실패는 기존대로 조회 오류입니다.
- `skills/issue-watch/scripts/watchdog.test.mjs`. gh stub 에 not found 픽스처를 더했습니다. 테스트는 not found 완료, 대기 제한 시간·자식 종료, 파싱 경계 사례를 다룹니다.
- `skills/issue-watch/SKILL.md`. 점검 항목 2번에 not found 처리를 한 문장 더했습니다.

## 검증

- `node --test skills/issue-watch/scripts/watchdog.test.mjs`. 8 pass / 0 fail.
- `bash -n skills/issue-watch/scripts/watchdog.sh` 통과.
- 코드 리뷰(issue-review). critical 0 / high 0 / medium 0 / low 2.

## 남은 이슈

- (low) not found 판정이 gh 의 영어 오류 문구 `Could not resolve to an issue` 에 의존합니다. 문구가 바뀌면 조회 실패로 돌아갑니다. gh 2.102.0 실제 출력과는 일치합니다.
- (low) 파싱 테스트에서 상태 조회가 한 번도 없으면 `views.length` 가 TypeError 로 실패해 메시지가 흐려집니다. 실패는 그대로 실패입니다.
