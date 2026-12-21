## 작업 요약

비관리 위치(Git 저장소가 아닌 폴더 및 `.issue/`가 없는 저장소의 main·이슈 형식 브랜치)에서 `cat <<'EOF'` 같은 따옴표 구분자 읽기 전용 heredoc 명령이 `start-gate` 훅에 의해 거부되던 문제를 수정했습니다.
원인은 `hooks/start-gate-shell.mjs`의 `reinterpretedSyntax`가 따옴표 밖의 `<<`를 구분자 인용 여부와 대상 명령에 관계없이 재해석 문법으로 판정해 `unresolved-managed`와 `strict`를 켠 것입니다.
이제 따옴표 구분자로 본문 치환이 꺼지고 정상 종료되며 출력·추가 입력 리다이렉션과 재해석 문법이 없는 읽기 전용 명령(`cat`, `grep`, `rg`, `head`, `tail`, `wc`, `sed -n <범위>p`)만 비관리 위치에서 위임합니다. 셸·인터프리터(`python3`, `node` 등)·비인용 heredoc·here-string·쓰기 heredoc·단독 heredoc과 gate 없는 관리 저장소 판정은 기존 거부를 유지합니다.

## 판정 비교

`hooks/start-gate.mjs`에 동일한 입력 매트릭스를 넣어 전(`b5a38d14`)과 후(`3ca3da78`)의 판정을 비교했습니다.
비관리 위치 3곳(`outside`, `unmanaged-main`, `unmanaged-issue`) 및 gate 없는 관리 저장소(`managed-issue`) × 도구 2개(`Bash`, `run_terminal_command`) × 명령 17종(총 136건)입니다.

| 명령 | 비관리 위치(전) | 비관리 위치(후) | gate 없는 관리 저장소(후) |
| --- | --- | --- | --- |
| `cat <<'EOF'\nhi\nEOF` | **deny** | 위임 | deny |
| `cat <<"EOF"\nhi\nEOF` | **deny** | 위임 | deny |
| `cat <<-'EOF'\n\thi\n\tEOF` | **deny** | 위임 | deny |
| `cat <<'EOF'\nit's $(git commit -m x) && bash\nEOF` | **deny** | 위임 | deny |
| `cat <<'EOF' \| grep hi\nhi\nEOF` | **deny** | 위임 | deny |
| `grep hi <<'EOF'\nhi\nEOF` | **deny** | 위임 | deny |
| `cat <<EOF\n$(git commit -m x)\nEOF` | deny | deny | deny |
| `cat <<EOF\nhi\nEOF` | deny | deny | deny |
| `cat <<< text` | deny | deny | deny |
| `bash <<'EOF'\nhi\nEOF` | deny | deny | deny |
| `cat <<'EOF' \| bash\nhi\nEOF` | deny | deny | deny |
| `python3 -I - <<'EOF'\nprint(1)\nEOF` | deny | deny | deny |
| `node <<'EOF'\nconsole.log(1)\nEOF` | deny | deny | deny |
| `cat <<'EOF' > out.txt\nhi\nEOF` | deny | deny | deny |
| `cat <<'EOF' > '<managed>/out.txt'\nhi\nEOF` | deny | deny | deny |
| `python3 -I /tmp/x.py` | 위임 | 위임 | deny |
| `ls -a` | 위임 | 위임 | 위임 |

| 집계 | 전 | 후 | 변화 |
| --- | ---: | ---: | ---: |
| 비관리 위치 deny (102건 중) | 90 | 54 | **-36** |
| 비관리 위치 위임 (102건 중) | 12 | 48 | **+36** |
| gate 없는 관리 저장소 deny (34건 중) | 32 | 32 | **0** |
| gate 없는 관리 저장소 위임 (34건 중) | 2 | 2 | **0** |

원본 측정 결과는 `.issue/611/evidence/before/decisions.txt`와 `.issue/611/evidence/after/decisions.txt`에 저장되어 있습니다. UI 변경이 없는 훅 로직 수정이므로 스크린샷 캡처는 생략하고 동일 매트릭스의 훅 판정 원본과 테스트 실행 결과를 증거로 남겼습니다.

## 변경 파일

- `hooks/start-gate-shell.mjs`: 따옴표 구분자 heredoc(`<<'EOF'`, `<<"EOF"`, `<<-'EOF'`, `<<-"EOF"`)을 헤더와 본문 경계 기준으로 분리하는 `extractQuotedHeredocs`, 읽기 전용 명령을 검증하는 `readOnlyHeredocCommand`, 연산자·리다이렉션·단독 heredoc 세그먼트를 검증하는 `isSafeReadOnlyHeredoc`을 추가했습니다. 안전한 읽기 전용 heredoc으로 확정된 경우에만 헤더 기준으로 `unsafeSyntax`를 끄되 `unsafe`는 유지해 관리 저장소의 기존 gate 판정을 보존합니다.
- `hooks/start-gate-review-regressions.test.mjs`: 비관리 위치(Git 밖, 비관리 main, 비관리 이슈 브랜치)와 gate 없는 관리 이슈 브랜치에서 `Bash`·`run_terminal_command` 양쪽 도구로 따옴표 읽기 전용 heredoc 위임, 비인용·here-string·미종료·CRLF·단독 heredoc·셸·인터프리터(`python3`, `node`, `perl`, `ruby`, `awk`)·쓰기 리다이렉션·경로 위장·후속 비읽기 명령 결합의 거부 유지를 검증하는 `#611` 회귀 테스트를 추가했습니다.

## 검증

- `node --test hooks/start-gate*.test.mjs`: 600개 테스트 전체 통과(실패 0건). 원본은 `.issue/611/evidence/after/tests.txt`에 있습니다.
- `node --test hooks/check-cli.test.mjs hooks/issue-create.test.mjs hooks/read-stdin.test.mjs`: 53개 테스트 전체 통과(실패 0건).
- 코드 리뷰(`issue-review`): 초기 리뷰에서 지적된 명령어 없는 단독 heredoc 세그먼트(zsh `READNULLCMD` 우회 가능성)를 커밋 `3ca3da78`에서 차단한 뒤 최종 커밋 기준으로 재검토를 완료했습니다(`STATUS=reviewed`, `critical:0, high:0, medium:0, low:0`, `BLOCKING=0`).

## 남은 이슈

- 없음
