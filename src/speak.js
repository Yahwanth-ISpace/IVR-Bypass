import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { config } from './config.js';
import { mulawToWav } from './audio.js';
import { synthesizeMulaw } from './tts.js';

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
    });
    let error = '';
    child.stderr.on('data', (chunk) => {
      error += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(error.trim() || `Speech player exited ${code}`));
    });
  });
}

function toneWav(freqs, ms) {
  const sampleRate = 8000;
  const count = Math.floor((sampleRate * ms) / 1000);
  const data = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i += 1) {
    let sample = 0;
    for (const freq of freqs) sample += Math.sin((2 * Math.PI * freq * i) / sampleRate);
    const edge = Math.min(1, i / 180, (count - i) / 180);
    const value = Math.max(-1, Math.min(1, (sample / freqs.length) * edge));
    data.writeInt16LE(Math.round(value * 9000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

async function playWavBuffer(wav) {
  const file = path.join(os.tmpdir(), `ivr-audio-${Date.now()}.wav`);
  fs.writeFileSync(file, wav);
  const saved = file.replace(/'/g, "''");
  try {
    await runPowerShell(`
Add-Type -AssemblyName System.Media
$player = New-Object System.Media.SoundPlayer '${saved}'
$player.PlaySync()
`);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

export async function speakText(text, who) {
  const clean = String(text ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 240);
  if (!clean) return;
  if (who === 'ai' && config.eleven.key && config.eleven.voiceId) {
    try {
      const mulaw = await synthesizeMulaw(clean);
      await playWavBuffer(mulawToWav(mulaw));
      return;
    } catch (error) {
      console.warn('ElevenLabs demo speech failed, falling back to system voice:', error.message);
    }
  }
  const gender = who === 'ai' ? 'Female' : 'Male';
  const saved = clean.replace(/'/g, "''");
  await runPowerShell(`
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.Rate = -1
try { $voice.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::${gender}) } catch {}
$voice.Speak('${saved}')
`);
}

export async function playKeypadTone() {
  await playWavBuffer(toneWav([697, 1209], 320));
}
