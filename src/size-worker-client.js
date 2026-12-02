import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { failedTrial, memoryFailure, trialSchedule } from './benchmark-cases.js';

const defaultWorker = fileURLToPath(new URL('./size-worker.js', import.meta.url));
const diagnosticLimit = 8192;

function trialKey({ workload, variant, repetition, readTimingEnabled }) {
  return JSON.stringify([workload, variant, repetition, readTimingEnabled]);
}

/** Preserve records delivered before a fatal worker exit and fill gaps from the same schedule. */
export async function runSizeWorker(options, { workerFile = defaultWorker, cleanup } = {}) {
  const schedule = trialSchedule(options, true);
  const completed = new Map();
  const committed = new Set();
  const worker = fork(workerFile, {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let tail = '';
  let ranOutOfMemory = false;
  let diagnostic = '';
  let sendError;
  worker.stderr.setEncoding('utf8');
  worker.stderr.on('data', chunk => {
    tail = (tail + chunk).slice(-diagnosticLimit);
    if (!ranOutOfMemory && memoryFailure.test(tail)) {
      ranOutOfMemory = true;
      diagnostic = tail.split('\n').find(line => memoryFailure.test(line)) ?? '';
    }
  });
  worker.on('message', message => {
    if (message.type === 'trial') completed.set(trialKey(message.record), message.record);
    if (message.type === 'commit') committed.add(message.id);
  });
  const { code, signal } = await new Promise(resolve => {
    worker.once('error', error => { sendError = error; });
    worker.once('close', (code, signal) => resolve({ code, signal }));
    worker.send(options, error => { if (error) sendError = error; });
  });

  if (signal || code !== 0 || sendError || completed.size !== schedule.length) {
    const reason = [`Size worker exited at ${options.nodeCount} nodes`,
      signal ?? (code === null ? null : `exit code ${code}`),
      sendError?.message,
      diagnostic || tail.trim().split('\n').find(Boolean),
    ].filter(Boolean).join(': ');
    if (committed.size && cleanup) {
      try {
        await cleanup([...committed]);
      } catch (error) {
        process.stderr.write(`Benchmark cleanup failed: ${error.message}\n`);
      }
    }
    if (completed.size === schedule.length) process.stderr.write(`${reason}\n`);
    return schedule.map(candidate => completed.get(trialKey(candidate)) ??
      failedTrial(candidate, options.nodeCount, reason));
  }

  return schedule.map(candidate => completed.get(trialKey(candidate)));
}
