import { parseSttEndpoints, speechEngines } from './sttEndpoints';

const endpoints = JSON.stringify({
  main: { baseURL: 'https://stt.example.com/v1', apiKey: 'secret-key' },
  voices: { baseURL: 'http://localhost:9000' },
});
const none = { endpoints: '', provider: '', diarizeProvider: '', fallbackProvider: '', dictationProvider: '', neededBy: [] };

describe('speech engines', () => {
  it('are none when nothing is set', () => {
    expect(speechEngines(none)).toEqual({ endpoints: {}, provider: '', diarizeProvider: '', fallbackProvider: '', dictationProvider: '' });
  });

  it('are read by name', () => {
    const engines = speechEngines({ ...none, endpoints, provider: 'main', diarizeProvider: 'voices', neededBy: ['OATS_APP_ENABLED'] });
    expect(engines.endpoints.main.baseURL).toBe('https://stt.example.com/v1');
  });

  it('stop the start when one that is needed or named is missing', () => {
    expect(() => speechEngines({ ...none, neededBy: ['OATS_APP_ENABLED'] })).toThrow('OATS_APP_ENABLED needs');
    expect(() => speechEngines({ ...none, endpoints, provider: 'other' })).toThrow('names "other"');
    expect(() => speechEngines({ ...none, endpoints, provider: 'main', fallbackProvider: 'gone' })).toThrow(
      'NEUROLINK_STT_FALLBACK_PROVIDER names "gone"',
    );
    expect(() => speechEngines({ ...none, endpoints, provider: 'constructor' })).toThrow('names "constructor"');
  });

  it('never quote a value in what is wrong with them', () => {
    for (const raw of ['{"main": "secret-key"', '{"main":{"baseURL":"secret-key"}}', '{"main":{"baseURL":"https://a.b","secret":"secret-key"}}']) {
      expect(() => parseSttEndpoints(raw)).toThrow(/^(?!.*secret-key)/);
    }
  });
});
