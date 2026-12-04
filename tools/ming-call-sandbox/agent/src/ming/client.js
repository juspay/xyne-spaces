// Text calls to the Ming server's chat endpoint: transcription and tool routing.
import { CFG } from '../config.js';

export const SAMPLE_RATE = 24000;   // Ming speaks and listens in 24 kHz PCM16 mono

export async function chat(body) {
  const response = await fetch(`http://${CFG.mingHost}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    // modalities: text, or the endpoint also speaks every answer (a WAV nobody hears; ~10x slower).
    body: JSON.stringify({ model: CFG.mingModel, temperature: 0, modalities: ['text'], ...body }),
  });
  if (!response.ok) throw new Error(`chat ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return (await response.json()).choices?.[0]?.message;
}

function wav(pcm) {
  const b = Buffer.alloc(44 + pcm.length);
  b.write('RIFF', 0); b.writeUInt32LE(36 + pcm.length, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SAMPLE_RATE, 24);
  b.writeUInt32LE(SAMPLE_RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36);
  b.writeUInt32LE(pcm.length, 40); pcm.copy(b, 44);
  return b;
}

// Speech to text with the same model. The reply is pre-started with `Transcript: "` so the model
// writes the words down instead of answering them.
export async function transcribe(pcm) {
  const m = await chat({ max_tokens: 200, messages: [
    { role: 'system', content: 'You are an automatic speech recognition (ASR) system. You only write down the spoken words exactly, in the original language.' },
    { role: 'user', content: [{ type: 'text', text: 'Transcribe this recording word for word. Do not answer it.' },
      { type: 'input_audio', input_audio: { data: wav(pcm).toString('base64'), format: 'wav' } }] },
    { role: 'assistant', content: 'Transcript: "' }] });
  const out = (m?.content || '').trim();
  const text = (out.includes('"') ? out.replace(/"[^"]*$/, '') : out).trim();
  return text.replace(/^[A-Za-z]+\t/, '').trim();   // it sometimes prefixes a language tag: "English\t…"
}

// Tool arguments normally arrive as JSON. Two quirks of this server are handled too:
//   - a forced tool choice comes back in the model's raw markup:
//     "<tool_call>name <arg_key>k</arg_key> <arg_value>v</arg_value> …</tool_call>";
//   - lists sometimes arrive as JSON strings ("nodes": "[{…}]").
export function parseToolArgs(raw) {
  const decodeLists = (args) => {
    for (const k of Object.keys(args)) if (typeof args[k] === 'string' && /^\s*[[{]/.test(args[k])) { try { args[k] = JSON.parse(args[k]); } catch {} }
    return args;
  };
  try { return decodeLists(JSON.parse(raw || '{}')); } catch {}
  const args = {}, pair = /<arg_key>\s*([\s\S]*?)\s*<\/arg_key>\s*<arg_value>\s*([\s\S]*?)\s*<\/arg_value>/g;
  for (let m; (m = pair.exec(raw || '')); ) { try { args[m[1]] = JSON.parse(m[2]); } catch { args[m[1]] = m[2]; } }
  return decodeLists(args);
}
