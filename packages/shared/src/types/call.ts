export type CallParticipantMetadata = Record<string, unknown> & {
    removedByHost?: boolean;
    /** A lobby guest's P-256 public key (base64 raw); whoever admits them locks the call key to it. */
    guestPublicKey?: string;
    /** The call key locked to guestPublicKey, on service-keyed calls (see guestCallKeyBox in @xyne/spec). */
    guestKeyBox?: { ephemeralPublicKey: string; nonce: string; ciphertext: string };
}

export type HostControls = {
    turnOffAudio: boolean;
    turnOffCamera: boolean;
    turnOffScreenShare: boolean;
}

export const DEFAULT_HOST_CONTROLS: HostControls = {
    turnOffAudio: false,
    turnOffCamera: false,
    turnOffScreenShare: false,
}

export type TranscriptLanguage = {
    code: string;
    label: string;
}

export const SUPPORTED_TRANSCRIPT_LANGUAGES: TranscriptLanguage[] = [
    { code: 'en', label: 'English' },
    { code: 'hi', label: 'Hindi' },
    { code: 'es', label: 'Spanish' },
    { code: 'de', label: 'German' },
    { code: 'pt', label: 'Portuguese' },
    { code: 'ja', label: 'Japanese' },
]

export const ORIGINAL_TRANSCRIPT_LANGUAGE = 'original'

export type TranscriptTranslation = {
    status: 'pending' | 'ready';
    text?: string;
}
