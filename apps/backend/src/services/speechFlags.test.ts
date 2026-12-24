const flags: Record<string, unknown> = {};
const contexts: object[] = [];
const service = { ready: true, hangs: false };
const answer = async (key: string, fallback: unknown, context: object) => {
  contexts.push(context);
  if (service.hangs) await new Promise(() => undefined);
  return flags[key] ?? fallback;
};
jest.mock('@/services/superpositionClient', () => ({
  superpositionClient: { isReady: () => service.ready, getBooleanValue: answer, getStringValue: answer },
}));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }));
const defaults: Record<string, unknown> = {};
jest.mock('@/config/env', () => ({
  superpositionDefault: (key: string, codeDefault: unknown) => defaults[key] ?? codeDefault,
  config: {
    neurolinkSpeech: { provider: 'main', diarizeProvider: 'voices', rewriteModel: 'env-model', fallbackProvider: '', dictationProvider: '' },
    oatsApp: { notesModel: 'env-notes', voiceId: { url: 'http://voices.test', apiKey: '' } },
    oats: { sttEngine: 'neurolink', neurolink: { token: 'token' } },
    deepgram: { apiKey: '' },
  },
}));
jest.mock('./neurolinkSpeech', () => ({
  speechCapabilities: { decide: true, text: true },
  engineNamed: (name: string) => (['main', 'voices', 'second'].includes(name) ? name : undefined),
}));

import { areQualityReportsEnabled, areVoiceNamesEnabled, isOatsAppEnabled, oatsEngine, speechSettings, oatsAppNotesModel } from './speechFlags';

const user = { id: 'user-1', workspaceId: 'w1', email: 'a@example.com' };
const fromEnv = {
  engine: 'main',
  diarizeEngine: 'voices',
  rewriteModel: 'env-model',
  decide: true,
  fallbackEngine: '',
  dictationEngine: '',
  sentencePass: false,
  strictMeaning: true,
  onlyKnownLanguages: false,
};

beforeEach(() => {
  for (const values of [flags, defaults]) Object.keys(values).forEach((key) => delete values[key]);
  Object.assign(service, { ready: true, hangs: false });
  contexts.length = 0;
});

describe('speech flags', () => {
  it('are the environment’s settings until one is set, and the app is off', async () => {
    expect(await speechSettings(user)).toEqual(fromEnv);
    expect(await oatsAppNotesModel(user)).toBe('env-notes');
    expect(await oatsEngine(user)).toBe('neurolink');
    expect(await isOatsAppEnabled(user)).toBe(false);
    expect(await areVoiceNamesEnabled(user)).toBe(false);
    expect(await areQualityReportsEnabled(user)).toBe(true);
  });

  it('choose engines and models while the server runs', async () => {
    Object.assign(flags, {
      speech_engine: 'second',
      speech_rewrite_model: 'new-model',
      oats_notes_model: 'new-notes',
      oats_stt_engine: 'neurolink-sdk',
      speech_fallback_engine: 'second',
      speech_dictation_engine: 'second',
      speech_sentence_pass_enabled: true,
      oats_voice_names_enabled: true,
    });
    expect(await areVoiceNamesEnabled(user)).toBe(true);
    expect(await speechSettings(user)).toEqual({
      ...fromEnv,
      engine: 'second',
      rewriteModel: 'new-model',
      fallbackEngine: 'second',
      dictationEngine: 'second',
      sentencePass: true,
    });
    expect(await oatsAppNotesModel(user)).toBe('new-notes');
    expect(await oatsEngine(user)).toBe('neurolink-sdk');
  });

  it('switch each part off', async () => {
    Object.assign(flags, { speech_diarize_enabled: false, speech_rewrite_enabled: false, speech_decide_enabled: false, oats_notes_enabled: false });
    expect(await speechSettings(user)).toEqual({ ...fromEnv, diarizeEngine: '', rewriteModel: '', decide: false });
    expect(await oatsAppNotesModel(user)).toBe('');
  });

  it('cannot name an engine that is not configured', async () => {
    Object.assign(flags, { speech_engine: 'gone', oats_stt_engine: 'deepgram' });
    expect((await speechSettings(user)).engine).toBe('main');
    expect(await oatsEngine(user)).toBe('neurolink');
  });

  it('are read for the user, their workspace and their email', async () => {
    await isOatsAppEnabled(user);
    expect(contexts).toEqual([{ userId: 'user-1', workspaceId: 'w1', email: 'a@example.com' }]);
  });

  it('take SUPERPOSITION_DEFAULTS where there is no flag service', async () => {
    service.ready = false;
    defaults.oats_app_enabled = true;
    expect(await isOatsAppEnabled(user)).toBe(true);
    expect(contexts).toEqual([]);
  });

  it('do not wait for a flag service that hangs', async () => {
    service.hangs = true;
    expect(await speechSettings(user)).toEqual(fromEnv);
  });
});
