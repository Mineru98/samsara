// release-check-runner 가 --import 로 테스트 파일 프로세스에 싣는다(#596).
// 테스트가 시작될 때마다 이름을 동기로 남겨, 파일이 제한 시간을 넘기면 어느 테스트에서 멈췄는지 알린다.
// TAP 은 비동기로 흘러가므로 spawnSync 같은 동기 테스트만 이어지면 끝까지 밀린다. 테스트마다 한 번 양보해 흘려보낸다.
import { writeFileSync } from 'node:fs';
import { beforeEach } from 'node:test';

const progress = process.env.SAMSARA_RELEASE_CHECK_PROGRESS;
if (progress) {
  beforeEach((t) => {
    writeFileSync(progress, t.fullName ?? t.name);
    return new Promise(resolve => setImmediate(resolve));
  });
}
