import { KeyManagementServiceClient } from '@google-cloud/kms';
import { readCiphertexts } from '@/config/kmsCiphertextSource';

// Env vars that hold GCP KMS ciphertext (base64) whenever SECRETS_KMS_KEY_NAME is set. Which
// keys are decrypted, and where their ciphertext comes from, is up to readCiphertexts()
// (kmsCiphertextSource.ts; the default reads these listed names from env).
// Decrypted once at startup by loadKmsSecrets(); the plaintext is kept here and merged
// into config by env.ts, never written back to process.env (child processes inherit it).
// To produce a value:
//   printf '%s' "$VALUE" | gcloud kms encrypt --key=<key> --keyring=<ring> --location=<loc> \
//     --project=<project> --plaintext-file=- --ciphertext-file=- | base64
export const KMS_ENCRYPTED_KEYS = [
  'ACTIVITY_CLASSIFICATION_LITELLM_API_KEY',
  'API_KEY',
  'API_SUPPORT_CSAT_API_KEY',
  'APNS_P8_BASE64',
  'ASK_AI_LITELLM_API_KEY',
  'BITBUCKET_AUTH',
  'CALL_E2EE_MASTER_KEY',
  'CALL_E2EE_PREVIOUS_MASTER_KEYS',
  'CALL_LITELLM_API_KEY',
  'CALL_RECORDING_STITCH_CLIENT_KEY',
  'COMMON_DATABASE_URL',
  'DATABASE_READ_REPLICA_POOL_URL',
  'DATABASE_URL',
  'ENCRYPTION_KEY',
  'ENCRYPTION_SIGNING_PRIVATE_KEY',
  'FCM_SERVICE_ACCOUNT_BASE64',
  'FORM_FIELD_TEXT_HASH_KEY',
  'GENIUS_API_KEY',
  'GENIUS_UPI_ANALYTICS_API_KEY',
  'GITHUB_TOKEN',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_PUBSUB_SERVICE_ACCOUNT_BASE64',
  'GOOGLE_REFRESH_TOKEN',
  'INTERNAL_S2S_KEY',
  'INTERNAL_SERVICE_SECRET',
  'JENKINS_API_TOKEN',
  'JENKINS_WEBHOOK_SECRET',
  'JEV_API_KEY',
  'JWT_SECRET',
  'LANGFUSE_SECRET_KEY',
  'LITELLM_API_KEY',
  'LIVEKIT_API_KEY',
  'LIVEKIT_API_SECRET',
  'LIVEKIT_WEBHOOK_API_KEY',
  'LIVEKIT_WEBHOOK_API_SECRET',
  'META_APP_SECRET',
  'META_IG_APP_SECRET',
  'META_WEBHOOK_VERIFY_TOKEN',
  'METTLE_TOKEN',
  'METTLE_USER_SYNC_API_KEY',
  'MICROSOFT_CLIENT_SECRET',
  'NOTION_CLIENT_SECRET',
  'OPENAI_API_KEY',
  'PULSE_AUTHORIZATION',
  'QUERY_ROUTING_KEY',
  'REDIS_PASSWORD',
  'RESEARCH_AGENT_API_KEY',
  'SAM_API_KEY',
  'SCM_WEBHOOK_SECRET',
  'SLACK_BOT_TOKEN',
  'SLACK_SIGNING_SECRET',
  'SUDO_QUERY_TOKEN',
  'SUPERPOSITION_TOKEN',
  'TEAM_INTELLIGENCE_SYNC_API_KEY',
  'TRANSCRIPTION_AGENT_API_KEY',
  'USER_DEACTIVATION_SERVICE_SECRET',
  'VESPA_FEED_TOKEN',
  'VESPA_QUERY_TOKEN',
  'WORKFLOW_TRANSIT_CLIENT_KEY',
  'XOR_API_KEY',
  'XYNE_API_KEY',
  'CLAW_DELEGATION_PRIVATE_KEY',
  'Y_SWEET_BACKEND_PRIVATE_KEY',
  'ZERO_UPSTREAM_DB',
] as const;

/**
 * Ciphertext this service only passes on: a key it may not use opens them, inside the encryption
 * service. Mounted beside the others, so left as they are here.
 */
const PASSED_ON_SEALED: readonly string[] = [
  'LIVEKIT_API_KEY',
  'LIVEKIT_API_SECRET',
  'LIVEKIT_WEBHOOK_API_KEY',
  'LIVEKIT_WEBHOOK_API_SECRET',
];

let decrypted: Record<string, string> | null = null;

export function isKmsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.SECRETS_KMS_KEY_NAME?.trim());
}

export async function loadKmsSecrets(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (!isKmsEnabled(env)) {
    decrypted = {};
    return;
  }
  const keyName = env.SECRETS_KMS_KEY_NAME!.trim();
  const kms = new KeyManagementServiceClient();
  const ciphertexts = readCiphertexts(env, KMS_ENCRYPTED_KEYS);
  const entries = await Promise.all(
    ciphertexts.map(async ([key, ciphertext]) => {
      if (PASSED_ON_SEALED.includes(key)) return [key, ciphertext] as const;
      try {
        const [result] = await kms.decrypt({ name: keyName, ciphertext: Buffer.from(ciphertext, 'base64') });
        return [key, Buffer.from(result.plaintext as Uint8Array).toString('utf8').trim()] as const;
      } catch (error) {
        throw new Error(`KMS decryption failed for ${key}: ${(error as Error).message}`);
      }
    })
  );
  decrypted = Object.fromEntries(entries);
}

export function getKmsSecrets(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (decrypted) return decrypted;
  if (isKmsEnabled(env)) {
    throw new Error('SECRETS_KMS_KEY_NAME is set but KMS secrets were not loaded; start via src/main.ts or src/main-worker.ts');
  }
  return {};
}
