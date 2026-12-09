import { mulawToWav } from './audio.js';
import { transcribeLocalWhisper } from './local-whisper.js';

export async function transcribeMulaw(mulaw) {
  const wav = mulawToWav(mulaw);
  const { segments } = await transcribeLocalWhisper(wav, 'turn.wav');
  return (segments || []).map((s) => s.text).join(' ').trim();
}
