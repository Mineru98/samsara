import { fstatSync, readSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isolatedReview, recheckIsolatedTab } from './isolated-review.mjs';
import { createReviewRunner, discardCompleted, finishFallback, recheckTab } from './review-runner.mjs';

try {
  const args = process.argv.slice(2);
  const tab = args.length === 4 && args[0] === '--isolated-tab';
  const direct = args.length === 1 && args[0] !== '--isolated-tab';
  if (!tab && !direct && !(args.length === 4 && args[0] === 'finish-fallback' && args[3] === '--agent-exited') &&
      !(args.length === 3 && ['discard-completed', 'recheck-isolated-tab'].includes(args[0]))) {
    throw new Error('usage: node run-review.mjs <request.json> | --isolated-tab <request.json> <socket> <model> | recheck-isolated-tab <request.json> <recheckToken> | finish-fallback <request.json> <token> --agent-exited | discard-completed <request.json> <token>');
  }
  const request = JSON.parse(await readFile(args.length === 1 ? args[0] : args[1], 'utf8'));
  const outcome = tab ? await createReviewRunner({ isolatedTab: async (request, claim, saveOwner) => {
    let key;
    try {
      const info = fstatSync(3);
      if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) || info.size < 16 || info.size > 4097) return { state: 'not_started' };
      const buffer = Buffer.alloc(info.size);
      if (readSync(3, buffer, 0, buffer.length, 0) !== buffer.length) return { state: 'not_started' };
      key = buffer.toString('utf8').replace(/\n$/, '');
    } catch { return { state: 'not_started' }; }
    return isolatedReview(request, { claim, saveOwner, socket: args[2], model: args[3], key });
  } })(request) : args.length === 1 ? await createReviewRunner()(request)
    : args[0] === 'recheck-isolated-tab' ? await recheckTab(request, args[2], recheckIsolatedTab)
    : args[0] === 'finish-fallback' ? await finishFallback(request, args[2], { agentExited: true })
      : await discardCompleted(request, args[2]);
  console.log(JSON.stringify(outcome));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
