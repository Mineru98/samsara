# Resolver 모의 검증

기준 커밋은 `9632991309846f76399aead49ef74af575b35827`이다. 아래 명령은 테스트용 가짜 CLI를 사용한다.

```sh
node --test --test-name-pattern='지침과 프롬프트|격리 실행이 불가능|마커만 걷어낸' skills/issue-merge/scripts/issue-merge-resolver.test.mjs
```

세 검사가 모두 통과했다. 건너뛴 검사는 없었다.

- 선택한 단계의 모델·effort와 역할 지침·작업 프롬프트가 가짜 CLI에 전달됐다.
- 가짜 sandbox 사전 점검이 실패하면 resolver가 모델 실행 전에 멈췄다.
- 합성 충돌의 마커만 제거하는 가짜 resolver는 Git 상태 검사에서 성공으로 판정됐다. 이 검사는 양쪽 요구의 의미 보존을 판정하지 않는다.

실제 Yamato 호출, 실제 모델에 의한 충돌 해결, 그 결과의 양쪽 요구 보존 및 제품 종료 상태는 **격리 조건 미충족으로 미검증**이다.
