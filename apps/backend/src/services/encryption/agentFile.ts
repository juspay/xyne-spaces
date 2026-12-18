import axios from 'axios';
import { config } from '@/config/env';
import { currentWorkspaceId } from '@/database/tenant/context';
import { clientFileCaller } from '@/middleware/clientFileEncryption';
import { Readable } from 'node:stream';
import { collect, reencryptFileForClient, sealFile } from '@/services/storage/fileContainerStream';

/**
 * An uploaded file as the transcription agent gets it (a voice signature's audio). Its field is
 * unreadableFile() in its contract: with client file encryption the browser sends a transit
 * container, which the encryption service opens and re-encrypts for the agent's pinned key (the
 * version the agent's /health names), so the backend never reads the file. Without it (encryption off)
 * the plaintext goes as before.
 */
export async function fileForTranscriptionAgent(file: Buffer): Promise<Buffer> {
  const caller = clientFileCaller();
  if (!caller) return file;
  const workspaceId = currentWorkspaceId();
  if (!workspaceId) throw new Error('No workspace in tenant context for an encrypted upload to the agent');
  const version = await transcriptionAgentKeyVersion();
  const sealed = sealFile(Readable.from([file]), { workspaceId, caller, chunkSize: config.enc.storageFileChunkSize });
  return collect(reencryptFileForClient(sealed.stream, { workspaceId, caller: { proxyClient: { role: 'transcription', version } } }));
}

/** The transcription agent's pinned transit key version, as its /health names it. */
async function transcriptionAgentKeyVersion(): Promise<number> {
  if (!config.pythonAgentUrl) throw new Error('PYTHON_AGENT_URL is not configured');
  const { data } = await axios.get<{ transitKeyVersion?: unknown }>(`${config.pythonAgentUrl}/health`, { timeout: 10_000 });
  const version = data.transitKeyVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new Error('Transcription agent has no transit key version');
  }
  return version;
}
