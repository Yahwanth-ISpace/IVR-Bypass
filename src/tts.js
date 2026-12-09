import { config } from './config.js';
import { log } from './sessions.js';

const FRAME = 160;

export async function synthesizeMulaw(text) {
  const { key, voiceId, modelId, speed } = config.eleven;
  if (!key || !voiceId) throw new Error('ElevenLabs key or voice id is missing.');
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=ulaw_8000`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': key,
      'Content-Type': 'application/json',
      Accept: 'audio/basic',
    },
    body: JSON.stringify({
      text,
      model_id: modelId,
      voice_settings: {
        stability: 0.48,
        similarity_boost: 0.78,
        speed: Number.isFinite(speed) ? Math.min(1.15, Math.max(0.75, speed)) : 0.88,
      },
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`ElevenLabs failed (${response.status}): ${body.slice(0, 240)}`);
  }
  const audio = Buffer.from(await response.arrayBuffer());
  if (audio.length >= 4 && audio.subarray(0, 4).toString() === 'RIFF') {
    throw new Error('ElevenLabs returned WAV instead of µ-law.');
  }
  return audio;
}

/** Stream 20 ms µ-law frames back to Twilio, then wait for the playback mark. */
export function playMulaw(session, mulaw) {
  const ws = session.ws;
  const { streamSid } = session;
  if (!ws || ws.readyState !== 1 || !streamSid) {
    throw new Error('Media stream is not connected.');
  }
  session.speaking = true;
  session.audioBuffer = Buffer.alloc(0);
  ws.send(JSON.stringify({ event: 'clear', streamSid }));

  return new Promise((resolve) => {
    let offset = 0;
    const markName = `spoken-${Date.now()}`;
    const finish = () => {
      session.speaking = false;
      session.ignoreAudioUntil = Date.now() + 450;
      resolve();
    };
    const timer = setInterval(() => {
      if (session.bridged || ws.readyState !== 1) {
        clearInterval(timer);
        finish();
        return;
      }
      if (offset >= mulaw.length) {
        clearInterval(timer);
        ws.send(JSON.stringify({ event: 'mark', streamSid, mark: { name: markName } }));
        const timeout = setTimeout(finish, 2000);
        session.pendingMarks.set(markName, () => {
          clearTimeout(timeout);
          session.pendingMarks.delete(markName);
          finish();
        });
        return;
      }
      const frame = mulaw.subarray(offset, Math.min(offset + FRAME, mulaw.length));
      offset += FRAME;
      ws.send(
        JSON.stringify({
          event: 'media',
          streamSid,
          media: { payload: frame.toString('base64') },
        }),
      );
    }, 20);
  });
}

export async function speakOnCall(session, text) {
  const audio = await synthesizeMulaw(text);
  log(session, `Playing ${Math.round(audio.length / 8)} ms of speech`);
  await playMulaw(session, audio);
}
