import { createTransformerServer, loadConfig } from './server.js';

const config = loadConfig();
const server = createTransformerServer(config);

server.listen(config.port, () => {
  console.log(JSON.stringify({ level: 'info', message: 'transformer listening', port: config.port }));
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
