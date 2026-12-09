/** ITU-T G.711 µ-law decode. Twilio silence is 0xFF and lands on 0. */
export function mulawDecode(uLaw) {
  const u = (~uLaw) & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = ((mantissa << 3) + 0x84) << exponent;
  sample -= 0x84;
  if (sign) sample = -sample;
  if (sample > 32767) return 32767;
  if (sample < -32768) return -32768;
  return sample;
}

export function mulawToWav(mulaw) {
  const pcm = Buffer.alloc(mulaw.length * 2);
  for (let i = 0; i < mulaw.length; i += 1) {
    pcm.writeInt16LE(mulawDecode(mulaw[i]), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

const SILENCE = new Set([0xff, 0xfe, 0xfd, 0x7f, 0x7e, 0x7d]);

export function isSilentByte(b) {
  return SILENCE.has(b);
}

export function speechRatio(buffer) {
  if (!buffer.length) return 0;
  let speech = 0;
  for (const b of buffer) {
    if (!isSilentByte(b)) speech += 1;
  }
  return speech / buffer.length;
}

/** True when the last `tailBytes` are almost all µ-law silence. */
export function tailIsSilent(buffer, tailBytes, ratio = 0.9) {
  if (buffer.length < tailBytes) return false;
  const tail = buffer.subarray(buffer.length - tailBytes);
  let silent = 0;
  for (const b of tail) {
    if (isSilentByte(b)) silent += 1;
  }
  return silent / tail.length >= ratio;
}
