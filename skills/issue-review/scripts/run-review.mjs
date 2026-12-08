import { readFile } from 'node:fs/promises';
import { createReviewRunner, discardCompleted, finishFallback } from './review-runner.mjs';

try {
  const args = process.argv.slice(2);
  if (args.length !== 1 && !(args.length === 4 && args[0] === 'finish-fallback' && args[3] === '--agent-exited') &&
      !(args.length === 3 && args[0] === 'discard-completed')) {
    throw new Error('usage: node run-review.mjs <request.json> | finish-fallback <request.json> <token> --agent-exited | discard-completed <request.json> <token>');
  }
  const request = JSON.parse(await readFile(args.length === 1 ? args[0] : args[1], 'utf8'));
  const outcome = args.length === 1 ? await createReviewRunner()(request)
    : args[0] === 'finish-fallback' ? await finishFallback(request, args[2], { agentExited: true })
      : await discardCompleted(request, args[2]);
  console.log(JSON.stringify(outcome));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
