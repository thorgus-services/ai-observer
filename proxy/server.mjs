import grpc from '@grpc/grpc-js';
import { rewriteRequest, incomingContext } from './lens.mjs';
import { deriveContext, resolveRepoRoot } from './context.mjs';

const LISTEN = process.env.LISTEN || '0.0.0.0:4317';
const COLLECTOR_TARGET = process.env.COLLECTOR_TARGET || 'otel-collector:4317';
const REPOS_ROOT = process.env.REPOS_ROOT || '/repos';

const passthrough = (b) => b;

const SIGNAL_PATHS = {
  metrics: '/opentelemetry.proto.collector.metrics.v1.MetricsService/Export',
  logs: '/opentelemetry.proto.collector.logs.v1.LogsService/Export',
  traces: '/opentelemetry.proto.collector.trace.v1.TraceService/Export',
};

function methodDefinition(path) {
  return {
    path,
    requestStream: false,
    responseStream: false,
    requestSerialize: passthrough,
    requestDeserialize: passthrough,
    responseSerialize: passthrough,
    responseDeserialize: passthrough,
    originalName: 'Export',
  };
}

const forwardClient = new (grpc.makeGenericClientConstructor(
  { Export: methodDefinition(SIGNAL_PATHS.metrics) },
  'OtlpForward'
))(COLLECTOR_TARGET, grpc.credentials.createInsecure());

function forward(buf) {
  return new Promise((resolve, reject) => {
    forwardClient.Export(buf, (err, res) => (err ? reject(err) : resolve(res)));
  });
}

const lastContext = new Map();

function enrich(buf) {
  const ctx = incomingContext(buf);
  const repoRoot = resolveRepoRoot(REPOS_ROOT, ctx['sdd.repo']);
  // pr-review is a launch-time override, not harness state: never overwrite it.
  if (!repoRoot || ctx['sdd.phase'] === 'pr-review') return buf;
  const fresh = deriveContext(repoRoot);
  if (!fresh) return buf;
  const prev = lastContext.get(ctx['sdd.repo']);
  if (!prev || Object.keys(fresh).some((k) => prev[k] !== fresh[k])) {
    lastContext.set(ctx['sdd.repo'], fresh);
    console.log(
      `[sdd-proxy] ${ctx['sdd.repo']} context: feature=${fresh['sdd.feature']} phase=${fresh['sdd.phase']} task=${fresh['sdd.task']} milestone=${fresh['sdd.milestone']}`
    );
  }
  return rewriteRequest(buf, fresh);
}

const server = new grpc.Server();
for (const path of Object.values(SIGNAL_PATHS)) {
  server.register(
    path,
    (call, callback) => {
      let payload;
      try {
        payload = enrich(call.request);
      } catch (err) {
        console.error(`[sdd-proxy] enrichment failed, passing through: ${err.message}`);
        payload = call.request;
      }
      forward(payload).then(
        () => callback(null, Buffer.alloc(0)),
        (err) =>
          callback({ code: grpc.status.UNAVAILABLE, message: `collector: ${err.message}` })
      );
    },
    passthrough,
    passthrough,
    'unary'
  );
}

server.bindAsync(LISTEN, grpc.ServerCredentials.createInsecure(), (err, port) => {
  if (err) {
    console.error(`[sdd-proxy] bind failed: ${err.message}`);
    process.exit(1);
  }
  console.log(`[sdd-proxy] listening on ${port}, forwarding to ${COLLECTOR_TARGET}, repos root ${REPOS_ROOT}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.tryShutdown(() => {
      forwardClient.close();
      process.exit(0);
    });
  });
}