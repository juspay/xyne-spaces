import 'dotenv/config';
import { loadKmsSecrets } from '@/config/kmsSecrets';

/**
 * The orchestrator's own process (ORCHESTRATOR_PORT): it builds and writes the documents the app's network sends and
 * runs its searches, and loads no database or queue code (see services/indexing/orchestratorServer.ts).
 */
async function main(): Promise<void> {
  await loadKmsSecrets();
  // The queue hooks go in before any queue module, as in index.ts and worker.ts.
  await import('./queues/jobScopeHooks.js');
  const { startOrchestratorServer, stopOrchestratorServer } = await import('./services/indexing/orchestratorServer.js');
  startOrchestratorServer();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      void stopOrchestratorServer().finally(() => process.exit(0));
    });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`Failed to start the orchestrator: ${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
