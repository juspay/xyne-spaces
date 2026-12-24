import { oatsAppStreamConfigSchema } from '@xyne/spec';

const learning = { enabled: true };
jest.mock('@/services/speechFlags', () => ({ isLanguageLearningEnabled: async () => learning.enabled }));
jest.mock('@/services/neurolinkSpeech', () => ({
  engineNamed: (name?: string) => (name && ['main', 'second'].includes(name.toLowerCase()) ? name.toLowerCase() : undefined),
}));
const heard: Record<string, string> = {};
jest.mock('@/services/redisService', () => ({ redisService: { getClient: () => ({ hgetall: async () => heard }) } }));

import { countedSpeech, learnedLanguages } from './oatsLanguages';
import { askedOfForm, isDictation, isOwnVoice, speechOptions, streamingOptions, withNames } from './oatsSpeech';

const user = { id: 'user-1' };
const settings = {
  engine: 'main',
  diarizeEngine: '',
  rewriteModel: 'text-model',
  decide: true,
  fallbackEngine: '',
  dictationEngine: '',
  sentencePass: true,
  strictMeaning: true,
  onlyKnownLanguages: false,
};
const noText = { ...settings, rewriteModel: '' };
const asked = (config: object) => oatsAppStreamConfigSchema.parse(config);

describe('what the Xyne Oats app asks for', () => {
  it('becomes options of the SDK', async () => {
    const options = await speechOptions(
      user,
      settings,
      asked({
        provider: 'Second',
        fallback: { provider: 'main', when: ['empty'] },
        language: 'hi',
        dictionary: [{ term: 'Xyne', heardAs: ['zyne'] }, { term: '' }, 'junk'],
        correction: { enabled: true, punctuate: true, rewrite: 'auto', cleanup: 'clean', format: { target: 'email', app: 'Mail', smart: true } },
      }),
    );
    expect(options).toMatchObject({
      provider: 'second',
      fallback: { provider: 'main', when: ['empty', 'error'] },
      language: 'hi',
      dictionary: [{ term: 'Xyne', heardAs: ['zyne'] }],
      correction: {
        enabled: true,
        guard: 'decide',
        rewrite: { provider: 'litellm', model: 'text-model', mode: 'auto' },
        cleanup: 'clean',
        format: { target: 'email', app: 'Mail', smart: true, provider: 'litellm', model: 'text-model' },
      },
    });
    expect(options).not.toHaveProperty('languagePreferences');
  });

  it('uses the default engine for a name it does not know, and no fallback to itself', async () => {
    const options = await speechOptions(user, settings, asked({ provider: 'gone', fallback: { provider: 'main' } }));
    expect(options.provider).toBe('main');
    expect(options).not.toHaveProperty('fallback');
  });

  it('keeps the rest of a config with fields it cannot read', () => {
    expect(asked({ provider: 7, language: 'not a tag!', languages: ['hi', 5, 'en'], channel: 'you', later: true })).toMatchObject({
      languages: ['hi', 'en'],
      channel: 'you',
    });
  });

  it('leaves out what needs a text model where there is none', async () => {
    const { correction } = await speechOptions(user, noText, asked({ correction: { rewrite: 'auto', format: { target: 'chat', smart: true } } }));
    expect(correction).toMatchObject({ rewrite: false, format: { target: 'chat', smart: false } });
  });

  it('expects the languages the app names, or else the learned ones', async () => {
    Object.assign(heard, { hi: '400', en: '300', ta: '5' });
    expect((await speechOptions(user, settings, asked({}))).languagePreferences).toEqual({ hi: 1, en: 1 });
    expect((await speechOptions(user, settings, asked({ languages: ['mr'] }))).languagePreferences).toEqual({ mr: 1 });
    learning.enabled = false;
    expect(await speechOptions(user, settings, asked({}))).not.toHaveProperty('languagePreferences');
    learning.enabled = true;
  });
});

describe('a dictation', () => {
  const dictation = asked({ provider: 'second', channel: 'dictation', correction: { rewrite: 'auto', format: { target: 'chat' } } });
  const call = asked({ provider: 'second', channel: 'you', correction: { rewrite: 'auto' } });

  it('is told from a call', () => {
    expect([dictation, call, asked({ channel: 'others' })].map(isDictation)).toEqual([true, false, false]);
  });

  it('goes to its own engine where one is set, and a call does not', async () => {
    const given = { ...settings, dictationEngine: 'main' };
    expect((await speechOptions(user, given, dictation)).provider).toBe('main');
    expect((await speechOptions(user, given, call)).provider).toBe('second');
  });

  it('is corrected and formatted in one call', async () => {
    expect((await speechOptions(user, settings, dictation)).correction).toMatchObject({ profile: 'dictation', format: { replacesRewrite: true } });
    expect((await speechOptions(user, settings, call)).correction).not.toHaveProperty('profile');
  });

  it('has its sentences heard again, if there is a text model to join them', () => {
    expect(streamingOptions(dictation, settings)).toEqual({ languageHistory: true, sentencePass: { enabled: true } });
    expect(streamingOptions(dictation, { ...settings, sentencePass: false })).toEqual({ languageHistory: true });
    expect(streamingOptions(dictation, noText)).toEqual({ languageHistory: true });
    expect(streamingOptions(call, settings)).toEqual({ languageHistory: true, reviseLanguages: true, rereadShort: true });
  });
});

describe('the deployment', () => {
  it('has a second engine for a client that names none', async () => {
    const given = { ...settings, fallbackEngine: 'second' };
    expect((await speechOptions(user, given, asked({}))).fallback).toEqual({ provider: 'second', when: ['empty', 'error'] });
    expect(await speechOptions(user, given, asked({ provider: 'second' }))).not.toHaveProperty('fallback');
  });

  it('can check meaning, and keep to a user’s own languages', async () => {
    const given = { ...settings, onlyKnownLanguages: true, strictMeaning: false };
    expect((await speechOptions(user, settings, asked({ correction: {} }))).correction).toMatchObject({ strictMeaning: true });
    expect((await speechOptions(user, given, asked({ correction: {} }))).correction).toMatchObject({ strictMeaning: false });
    expect(await speechOptions(user, given, asked({ channel: 'you', languages: ['hi', 'en'] }))).toMatchObject({ languageCandidates: ['hi', 'en'] });
    expect(await speechOptions(user, given, asked({ channel: 'others', languages: ['hi'] }))).not.toHaveProperty('languageCandidates');
  });
});

describe('a call', () => {
  it('has its people in the dictionary once, and an entry of the user first', () => {
    const own = { term: 'Priya', heardAs: ['Pria'] };
    expect(withNames([own], ['priya', ' Arjun ', 'Arjun', '', undefined])).toEqual([own, { term: 'Arjun', meaning: 'Someone on this call' }]);
  });

  it('is asked for by `cleanup`, whatever `rewrite` says', () => {
    const form = { correct: '1', rewrite: '0', user_name: 'Asha', names: '["Priya"]' };
    const call = askedOfForm({ ...form, cleanup: 'meeting' });
    expect(call.correction).toMatchObject({ enabled: true, rewrite: 'auto' });
    expect(call.dictionary?.map(({ term }) => term)).toEqual(['Asha', 'Priya']);
    expect(askedOfForm({ ...form, cleanup: 'meeting', names: 'not json' }).dictionary).toHaveLength(1);
    const recording = askedOfForm(form);
    expect(recording.correction?.rewrite).toBe(false);
    expect(recording.dictionary).toBeUndefined();
  });

  it('is always corrected, unless the app or the deployment says no', async () => {
    const rewriteOf = async (config: object, given = settings) =>
      (await speechOptions(user, given, asked(config), { alwaysRewrite: true })).correction?.rewrite;
    expect(await rewriteOf({ correction: { rewrite: 'auto' } })).toMatchObject({ model: 'text-model', mode: 'always' });
    expect(await rewriteOf({ correction: { rewrite: false } })).toBe(false);
    expect(await rewriteOf({ correction: { rewrite: 'auto' } }, noText)).toBe(false);
  });
});

describe('learning a user’s languages', () => {
  it('goes by their own voice only', () => {
    expect(isOwnVoice(asked({ channel: 'you' }))).toBe(true);
    expect(isOwnVoice(asked({ channel: 'others' }))).toBe(false);
    expect(isOwnVoice(asked({ correction: { format: { target: 'chat' } } }))).toBe(true);
    expect(isOwnVoice(asked({ correction: { context: 'Transcript of a meeting.' } }))).toBe(false);
  });

  it('takes nothing from short, guessed or unnamed speech', () => {
    const speech = { text: 'hello there', seconds: 4, language: 'en' };
    expect(countedSpeech(speech)).toEqual({ language: 'en', seconds: 4 });
    expect(countedSpeech({ ...speech, seconds: 900 })).toEqual({ language: 'en', seconds: 60 });
    for (const unsure of [{ seconds: 1 }, { text: ' ' }, { languageDetected: false }, { language: undefined }]) {
      expect(countedSpeech({ ...speech, ...unsure })).toBeUndefined();
    }
  });

  it('needs two minutes and a twentieth of what was said', () => {
    expect(
      learnedLanguages([
        { language: 'en', seconds: 3000 },
        { language: 'hi', seconds: 130 },
        { language: 'ta', seconds: 100 },
      ]),
    ).toEqual(['en']);
  });
});
