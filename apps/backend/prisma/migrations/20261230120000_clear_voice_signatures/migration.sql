-- Voice Signature is removed and nothing reads what it stored. Clear it, as it is biometric data.
UPDATE "public"."user_profiles"
SET "voiceSignature" = NULL, "hasVoiceSignature" = false
WHERE "voiceSignature" IS NOT NULL OR "hasVoiceSignature";
