// Text calls to the Ming server: speech to text, and picking a tool for what was said. Ming's
// realtime voice session can't call tools, so each request goes through a separate chat call.
import { CFG } from './config.ts';
import { SAMPLE_RATE } from './audio.ts';
import { TOOL_SCHEMAS } from './tools.ts';

interface ChatMessage { content?: string; tool_calls?: { function: { name: string; arguments?: string } }[] }

async function chat(body: Record<string, unknown>): Promise<ChatMessage | undefined> {
  const response = await fetch(`http://${CFG.mingHost}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    // Text only: otherwise the server also speaks every answer, about ten times slower.
    body: JSON.stringify({ model: CFG.mingModel, temperature: 0, modalities: ['text'], ...body }),
  });
  if (!response.ok) throw new Error(`chat ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return ((await response.json()) as { choices?: { message?: ChatMessage }[] }).choices?.[0]?.message;
}

function wav(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(SAMPLE_RATE, 24); h.writeUInt32LE(SAMPLE_RATE * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// The reply is pre-started with `Transcript: "` so the model writes the words down instead of answering.
export async function transcribe(pcm: Buffer): Promise<string> {
  const m = await chat({ max_tokens: 200, messages: [
    { role: 'system', content: 'You are a speech recognition system. Write down the spoken words exactly.' },
    { role: 'user', content: [{ type: 'text', text: 'Transcribe this recording word for word. Do not answer it.' },
      { type: 'input_audio', input_audio: { data: wav(pcm).toString('base64'), format: 'wav' } }] },
    { role: 'assistant', content: 'Transcript: "' }] });
  return (m?.content || '').replace(/"[^"]*$/, '').replace(/^[A-Za-z]+\t/, '').trim();
}

// Only turns with one of these words are routed, so small talk and background noise never act.
export const COMMAND_WORDS = /\b(ming|open\w*|show\w*|search\w*|look\w* up|go(ing)? back|back|pull\w* up|shar\w*|screen|scroll\w*|link|result|page|website|site|read|summar\w*)\b/i;

const ROUTER_PROMPT = 'You control a web browser shown on a shared screen in a video call. If the latest words clearly ask ' +
  'to search, open or read something, open a result, scroll, go back, or start or stop screen sharing, call the matching ' +
  'tool; otherwise answer "none". Speech is transcribed, so "dot" means "." in web addresses.';

export async function route(text: string, recent: string, currentUrl?: string): Promise<{ name: string; args: Record<string, unknown> }[]> {
  const reply = await chat({ max_tokens: 300, tools: TOOL_SCHEMAS, tool_choice: 'auto', messages: [
    { role: 'system', content: `${ROUTER_PROMPT} The browser is on: ${currentUrl || 'nothing yet'}.\nRecent conversation:\n${recent}` },
    { role: 'user', content: text }] });
  return (reply?.tool_calls || []).map((c) => {
    try { return { name: c.function.name, args: JSON.parse(c.function.arguments || '{}') }; } catch { return { name: c.function.name, args: {} }; }
  });
}
