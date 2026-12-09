import { speechRatio, tailIsSilent } from './audio.js';
import { handleCallerText } from './turn.js';
import { classifyUtterance, replyWithSense } from './llm.js';
import { transcribeMulaw } from './transcribe.js';
import { speakOnCall } from './tts.js';
import { getSession, log } from './sessions.js';
import { beginHandoff, maybeBridge, sendDigits } from './twilio-voice.js';

const SILENCE_TAIL = 5600;
const MIN_AUDIO = 8800;
const MAX_AUDIO = 8000 * 8;

function hooksFor(session) {
  return {
    speak: (text) => speakOnCall(session, text),
    sendDigit: (digit) => sendDigits(session, digit),
    classify: classifyUtterance,
    reply: replyWithSense,
    beginHandoff: () => beginHandoff(session),
    onGreetingDone: () => maybeBridge(session),
  };
}

export function enqueueUtterance(session, text) {
  session.turnChain = session.turnChain
    .then(() => handleCallerText(session, text, hooksFor(session)))
    .catch((error) => {
      session.error = error.message;
      log(session, error.message, 'error');
    });
  return session.turnChain;
}

function enqueueAudio(session, audio) {
  if (speechRatio(audio) < 0.08) {
    if (session.detector.sawHold && session.phase !== 'HOLD' && !session.greeted) {
      session.phase = 'HOLD';
      log(session, 'Hold audio with no speech. Still waiting.');
    }
    return;
  }
  session.turnChain = session.turnChain
    .then(async () => {
      const text = await transcribeMulaw(audio);
      if (!text) {
        if (session.detector.sawHold && !session.greeted) session.phase = 'HOLD';
        return;
      }
      await handleCallerText(session, text, hooksFor(session));
    })
    .catch((error) => {
      session.error = error.message;
      log(session, error.message, 'error');
    });
}

export function attachMediaSocket(ws, requestUrl) {
  const sessionId = new URL(requestUrl, 'http://localhost').searchParams.get('session');
  const session = getSession(sessionId || '');
  if (!session) {
    ws.close();
    return;
  }
  session.ws = ws;
  log(session, 'Media stream connected');

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.event === 'start') {
      session.streamSid = msg.start?.streamSid || session.streamSid;
      session.callSid = msg.start?.callSid || session.callSid;
      session.ws = ws;
      if (session.phase === 'DIALING') session.phase = 'LISTENING';
      log(session, 'Listening on the TPA audio');
      return;
    }
    if (msg.event === 'mark') {
      const name = msg.mark?.name;
      const done = name && session.pendingMarks.get(name);
      if (done) done();
      return;
    }
    if (msg.event === 'stop') {
      log(session, 'Media stream stopped');
      return;
    }
    if (msg.event !== 'media' || session.speaking || Date.now() < session.ignoreAudioUntil) return;
    const chunk = Buffer.from(msg.media?.payload || '', 'base64');
    if (!chunk.length) return;
    session.audioBuffer = Buffer.concat([session.audioBuffer, chunk]);
    const ready =
      session.audioBuffer.length >= MAX_AUDIO ||
      (session.audioBuffer.length >= MIN_AUDIO && tailIsSilent(session.audioBuffer, SILENCE_TAIL));
    if (!ready) return;
    const audio = session.audioBuffer;
    session.audioBuffer = Buffer.alloc(0);
    enqueueAudio(session, audio);
  });

  ws.on('close', () => {
    if (session.ws === ws && !session.bridged && session.phase !== 'ENDED') {
      log(session, 'Media socket closed');
    }
  });
}
