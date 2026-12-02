import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runSizeWorker } from '../src/size-worker-client.js';

const workerFile = fileURLToPath(new URL('./fixtures/size-worker.mjs', import.meta.url));

for (const mode of ['memory', 'signal']) {
  test(`preserves completed trials when a size worker exits unexpectedly (${mode})`, async () => {
    const removed = [];
    const trials = await runSizeWorker({ nodeCount: 10, repetitions: 1, seed: 2, mode }, {
      workerFile,
      cleanup: async ids => removed.push(...ids),
    });
    assert.deepEqual(removed, ['d081a599-e131-49fd-918c-dc8577d01919']);
    assert.equal(trials.length, 12);
    assert.equal(trials.filter(trial => trial.status === 'ok').length, 1);
    assert.equal(new Set(trials.map(trial => trial.variant)).size, 12);
    for (const trial of trials.filter(trial => trial.status !== 'ok')) {
      assert.equal(trial.nodeCount, 10);
      assert.equal(trial.status, mode === 'memory' ? 'memory' : 'error');
      assert.match(trial.error, mode === 'memory' ? /heap out of memory/ : /SIGKILL/);
    }
  });
}

test('recovers a failed control read independently of its completed timed pair', async () => {
  const trials = await runSizeWorker({
    nodeCount: 10, repetitions: 1, seed: 2, mode: 'signal', compareReadTiming: true,
  }, { workerFile });
  const pair = trials.filter(trial => trial.variant === 'adjacency/typed');
  assert.equal(pair.length, 2);
  assert.equal(pair.find(trial => trial.readTimingEnabled).status, 'ok');
  assert.equal(pair.find(trial => !trial.readTimingEnabled).status, 'error');
  assert.ok(trials.every(trial => typeof trial.readTimingEnabled === 'boolean'));
  assert.ok(trials.every(trial => trial.workload === 'read'));
});
