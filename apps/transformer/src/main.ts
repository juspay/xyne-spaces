import { setBrainHashKey } from '@xyne/transform';
import { loadKmsSecrets } from './kmsSecrets.js';
import { createTransformerServer, loadConfig } from './server.js';

loadKmsSecrets()
  .then((secrets) => {
    const config = loadConfig(process.env, secrets);
    if (config.brainHashKey) setBrainHashKey(config.brainHashKey);
    else console.log(JSON.stringify({ level: 'warn', message: 'BRAIN_HASH_KEY is not set: Brain files and requests will fail' }));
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
  })
  .catch((error: unknown) => {
    process.stderr.write(`Failed to start: ${error instanceof Error ? error.stack : String(error)}\n`);
    process.exit(1);
  });
