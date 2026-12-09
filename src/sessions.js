import { randomUUID } from 'crypto';
import { createDetector } from './detect.js';

const sessions = new Map();

export function createSession({ tpaNumber, bpoNumber, source }) {
  const session = {
    id: randomUUID(),
    tpaNumber,
    bpoNumber,
    source,
    phase: source === 'demo' ? 'LISTENING' : 'DIALING',
    callSid: null,
    bpoCallSid: null,
    streamSid: null,
    ws: null,
    room: '',
    events: [],
    transcript: [],
    detector: createDetector(),
    greeted: false,
    greetingDone: false,
    bridgeTurns: 0,
    englishDigitSent: false,
    handoffStarted: false,
    bpoAnswered: false,
    bpoAttempts: 0,
    bridged: false,
    speaking: false,
    unspoken: '',
    lastSpoken: '',
    ignoreAudioUntil: 0,
    audioBuffer: Buffer.alloc(0),
    turnChain: Promise.resolve(),
    pendingMarks: new Map(),
    listeners: new Set(),
    error: null,
    createdAt: new Date().toISOString(),
  };
  session.room = `bypass${session.id.replace(/-/g, '').slice(0, 24)}`;
  sessions.set(session.id, session);
  return session;
}

export function getSession(id) {
  return sessions.get(id) ?? null;
}

export function listSessions() {
  return [...sessions.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export function view(session) {
  return {
    id: session.id,
    phase: session.phase,
    tpaNumber: session.tpaNumber,
    bpoNumber: session.bpoNumber,
    source: session.source,
    callSid: session.callSid,
    bpoCallSid: session.bpoCallSid,
    events: session.events.slice(-80),
    transcript: session.transcript.slice(-40),
    understanding: session.understanding || null,
    detector: {
      ivr: session.detector.ivrScore,
      human: session.detector.humanScore,
      hold: session.detector.holdScore,
      sawHold: session.detector.sawHold,
      sawIvr: session.detector.sawIvr,
      transferred: session.detector.transferred,
      helpOffers: session.detector.helpOffers,
    },
    error: session.error,
    createdAt: session.createdAt,
  };
}

export function log(session, message, level = 'info') {
  session.events.push({ at: new Date().toISOString(), level, message });
  if (session.events.length > 200) session.events.shift();
  console.log(`[${session.id.slice(0, 8)}] ${message}`);
  publish(session);
}

export function publish(session) {
  for (const send of session.listeners) {
    try {
      send();
    } catch {
      session.listeners.delete(send);
    }
  }
}
