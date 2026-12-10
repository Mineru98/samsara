## 작업 요약
`--run-id`를 지정한 `record`만 finding의 파일과 줄 위치를 검증한다는 점을 명시했다. 위치 검증이 실패하면 기존 `review.json`을 보존한다. 실행 동작은 바뀌지 않았다.

## 변경 전후
기존 문장은 모든 `record`가 위치를 검증하는 것으로 읽혔다. 수정한 단락은 실행별 호출과 레거시 호출을 구분한다. 문서 변경이므로 화면 캡처 대신 [변경 전 단락](https://github.com/Mineru98/samsara/blob/main/.issue/548/evidence/before/location.txt)과 [변경 후 단락](https://github.com/Mineru98/samsara/blob/main/.issue/548/evidence/after/location.txt)을 남겼다.

## 검증
- 같은 위치 설명에서 `--run-id`와 레거시 예외를 찾는 검사는 변경 전 실패, 변경 후 통과했다.
- Linux 릴리스 검사 통과. 전체 테스트 2,547건 중 2,545건 통과, 실패 0건. `pwsh`가 없어 2건을 건너뛰었다.
- OCR은 Markdown을 대상으로 삼지 않아 건너뛰었다. 독립 문서 검토에서 나온 Low 1건은 `ccc3fcc2`에 반영했다.

## 남은 이슈
없음.
