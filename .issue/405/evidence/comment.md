## 작업 요약

목록 설정에 문자열이 아닌 원소가 있어도 Python CLI가 예외 없이 Node와 같은 방식으로 출력하도록 수정했습니다. null 다운로더에는 Node와 같이 기본값을 적용합니다.

## 변경 전후

`downloaders: [5]`로 `detect`를 실행했을 때 변경 전에는 `TypeError`로 종료 코드 1을 반환했습니다. 변경 후에는 다운로더를 출력하고 종료 코드 0을 반환합니다. 전후 원본은 증거 디렉터리의 `before/detect.txt`와 `after/detect.txt`에 있습니다. CLI 동작이므로 화면 캡처는 생략했습니다.

## 변경 파일

- `skills/gh-setup/scripts/gh_env.py`: 목록 원소의 출력 변환 및 null 기본값을 수정했습니다.
- `skills/gh-setup/scripts/gh-env.test.mjs`: 비문자열 목록 원소와 환경 변수 출력 비교를 추가했습니다.

## 검증

- 수정 전 확장한 회귀 테스트에서 `[5]`의 `detect`가 `TypeError`로 실패하는 것을 확인했습니다.
- `node --test --test-name-pattern='#398' skills/gh-setup/scripts/gh-env.test.mjs`: 통과.
- `node --test $(git ls-files '*.test.mjs')`: 1,204개 통과, 실패 0개, 12개 건너뜀.
- 독립 코드 리뷰: critical 0건, high 0건, medium 1건.

## 남은 이슈

- 소수 형태의 숫자 등에서 Node와 Python의 숫자 문자열 표현이 다른 문제는 [#413](https://github.com/Mineru98/samsara/issues/413)으로 분리했습니다. 대상 버전은 0.4.3입니다.
