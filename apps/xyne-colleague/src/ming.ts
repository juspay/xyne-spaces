// Speech to text through the Ming server's chat endpoint (the realtime session only speaks).
import { CFG } from './config.ts';

/** Audio in and out is 24 kHz PCM16 mono, Ming's native rate. */
export const SAMPLE_RATE = 24000;

interface ChatMessage { content?: string }

async function chat(body: Record<string, unknown>): Promise<ChatMessage | undefined> {
  const response = await fetch(`http://${CFG.mingHost}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    // Text only: otherwise the server also speaks every answer, about ten times slower.
    body: JSON.stringify({ model: CFG.mingModel, temperature: 0, modalities: ['text'], ...body }),
    signal: AbortSignal.timeout(20_000),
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
