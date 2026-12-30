/** Browsers may fill the list after the page has loaded; one that never does is given up on. */
export const VOICES_WAIT_MS = 1_500;

let voices: SpeechSynthesisVoice[] = [];
let listed: Promise<void> | null = null;

/** The browser's voices, looked up once per page and refreshed whenever the browser changes them. */
async function browserVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof speechSynthesis === 'undefined') return [];
  listed ??= new Promise<void>(resolve => {
    const timer = setTimeout(resolve, VOICES_WAIT_MS);
    const refresh = (): void => {
      voices = speechSynthesis.getVoices();
      if (voices.length === 0) return;
      clearTimeout(timer);
      resolve();
    };
    // Not addEventListener: older Safari has no event target here.
    speechSynthesis.onvoiceschanged = refresh;
    refresh();
  });
  await listed;
  return voices;
}

// Android writes "en_US".
const tagOf = (lang: string): string => lang.replace(/_/g, '-').toLowerCase();
const baseOf = (lang: string): string => tagOf(lang).split('-')[0] ?? '';

/**
 * A voice built into the device for this language, or undefined. "en" takes any English voice, and
 * "en-IN" any too, an Indian one first; among equals the browser's default wins.
 */
export async function builtInVoice(language: string): Promise<SpeechSynthesisVoice | undefined> {
  const usable = (await browserVoices()).filter(
    voice => voice.localService === true && baseOf(voice.lang) === baseOf(language),
  );
  const exact = usable.filter(voice => tagOf(voice.lang) === tagOf(language));
  const best = exact.length > 0 ? exact : usable;
  return best.find(voice => voice.default) ?? best[0];
}
