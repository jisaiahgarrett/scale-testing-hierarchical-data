export const readTimingHeader = 'X-Benchmark-Read-Timing';

export const serverTimingStages = [
  'postgresReadMs',
  'storageJsonParseMs',
  'storageProtobufDecodeMs',
  'protobufEncodeMs',
  'base64EncodeMs',
  'pathConversionMs',
  'graphqlMs',
  'responseJsonSerializeMs',
];

export function timedStage(timing, name, operation) {
  if (!timing) return operation();
  const start = performance.now();
  const finish = () => {
    timing[name] = (timing[name] ?? 0) + (performance.now() - start);
  };
  try {
    const result = operation();
    if (result && typeof result.then === 'function') return result.finally(finish);
    finish();
    return result;
  } catch (error) {
    finish();
    throw error;
  }
}
