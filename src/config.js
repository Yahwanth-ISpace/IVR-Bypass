import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnv(path.join(root, '.env'));

function clean(value) {
  return String(value ?? '').trim().replace(/^["']|["']$/g, '');
}

export const config = {
  port: Number(process.env.PORT || 3100),
  publicBaseUrl: clean(process.env.PUBLIC_BASE_URL).replace(/\/+$/, ''),
  twilio: {
    sid: clean(process.env.TWILIO_ACCOUNT_SID),
    token: clean(process.env.TWILIO_AUTH_TOKEN),
    from: clean(process.env.TWILIO_PHONE_NUMBER),
  },
  defaultTpa: clean(process.env.TWILIO_IVR_PHONE_NUMBER),
  defaultBpo: clean(process.env.IVR_AGENT_PHONE_NUMBER),
  pressEnglish: clean(process.env.IVR_PRESS_ENGLISH).toLowerCase() !== 'false',
  openaiKey: clean(process.env.OPENAI_API_KEY),
  geminiKey: clean(process.env.GEMINI_API_KEY),
  eleven: {
    key: clean(process.env.ELEVENLABS_API_KEY),
    voiceId: clean(process.env.ELEVENLABS_VOICE_ID),
    modelId: clean(process.env.ELEVENLABS_MODEL_ID) || 'eleven_turbo_v2_5',
    speed: Number(process.env.ELEVENLABS_SPEECH_SPEED || 0.88),
  },
};

export function mediaStreamUrl(sessionId) {
  if (!config.publicBaseUrl) {
    throw new Error('PUBLIC_BASE_URL is not set. Twilio needs a public HTTPS address.');
  }
  const wsBase = config.publicBaseUrl.replace(/^http/i, 'ws');
  return `${wsBase}/media?session=${encodeURIComponent(sessionId)}`;
}

export function appReady() {
  return Boolean(
    config.publicBaseUrl &&
      config.twilio.sid &&
      config.twilio.token &&
      config.twilio.from &&
      config.eleven.key &&
      config.eleven.voiceId,
  );
}
