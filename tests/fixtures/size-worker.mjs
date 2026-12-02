process.once('message', ({ nodeCount, mode, compareReadTiming }) => {
  process.send({ type: 'commit', id: 'd081a599-e131-49fd-918c-dc8577d01919' });
  process.send({
    type: 'trial',
    record: {
      workload: 'read', variant: 'adjacency/typed', repetition: 1, nodeCount, status: 'ok',
      ...(compareReadTiming && { readTimingEnabled: true }),
    },
  }, () => {
    if (mode === 'memory') {
      process.stderr.write('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n',
        () => process.exit(134));
    } else {
      process.kill(process.pid, 'SIGKILL');
    }
  });
});
