import { config } from './config.js';
import {
  englishDigit,
  isDecisive,
  reduceDetector,
  scoreTranscript,
  withLlm,
} from './detect.js';
import { GREETING } from './bridge.js';
import { log } from './sessions.js';

const LOCKED = new Set(['ENGAGING', 'CALLING_BPO', 'LIVE', 'ENDED']);

function mapPhase(detectorPhase, current) {
  if (LOCKED.has(current)) return current;
  if (detectorPhase === 'HUMAN') return 'HUMAN';
  if (detectorPhase === 'HOLD') return 'HOLD';
  if (detectorPhase === 'IVR') return 'IVR';
  if (current === 'DIALING') return 'LISTENING';
  return current === 'CONNECTING' ? 'LISTENING' : current;
}

function note(session, heard, decision, why, action, scores) {
  session.understanding = {
    heard,
    decision,
    why,
    action,
    scores: {
      ivr: scores?.ivr || 0,
      human: scores?.human || 0,
      hold: scores?.hold || 0,
    },
  };
}

async function say(session, text, hooks) {
  session.lastSpoken = text;
  session.transcript.push({ from: 'ai', text, at: new Date().toISOString() });
  log(session, `AI says: ${text}`);
  if (!hooks.speak) return;
  try {
    await hooks.speak(text);
    session.unspoken = '';
  } catch (error) {
    session.unspoken = text;
    log(session, `Playback failed (${error.message}). The line will be spoken when the BPO joins.`, 'warn');
  }
}

/**
 * One caller utterance.
 * hooks: { speak, sendDigit, classify, reply, beginHandoff, onGreetingDone }
 */
export async function handleCallerText(session, text, hooks) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  if (session.lastSpoken && clean.toLowerCase() === session.lastSpoken.toLowerCase()) {
    log(session, 'Ignored an echo of the AI voice');
    return;
  }

  session.transcript.push({ from: 'tpa', text: clean, at: new Date().toISOString() });
  log(session, `Heard: ${clean}`);

  if (!session.greeted && config.pressEnglish && !session.englishDigitSent && hooks.sendDigit) {
    const digit = englishDigit(clean);
    if (digit) {
      session.englishDigitSent = true;
      session.phase = 'IVR';
      note(
        session,
        clean,
        'IVR',
        'The menu offered English.',
        `Pressed ${digit} once, then stayed quiet.`,
        scoreTranscript(clean),
      );
      log(session, `IVR offered English. Sending keypad digit ${digit} and staying quiet.`);
      await hooks.sendDigit(digit);
      return;
    }
  }

  let scores = scoreTranscript(clean);
  if (hooks.acoustic) {
    const acoustic = await hooks.acoustic();
    if (acoustic && Number.isFinite(acoustic.score)) {
      scores.voice = acoustic.score;
      for (const reason of acoustic.reasons || []) scores.reasons.push(`voice:${reason}`);
    }
  }
  if ((hooks.alwaysClassify || !isDecisive(scores, session.detector)) && hooks.classify) {
    const label = await hooks.classify(clean);
    if (label) {
      scores = withLlm(scores, label);
      log(session, `Voice classifier called this ${label}`);
    }
  }

  if (session.greeted) {
    if (session.bridged || session.phase === 'LIVE' || session.bridgeTurns >= 2) return;
    session.bridgeTurns += 1;
    const reply = hooks.reply ? await hooks.reply(clean) : '';
    note(
      session,
      clean,
      'HUMAN',
      'A person is already on the line. The bot only keeps them there.',
      reply ? `Answered: ${reply}` : 'Stayed quiet while the representative is called.',
      scoreTranscript(clean),
    );
    if (reply) await say(session, reply, hooks);
    return;
  }

  const result = reduceDetector(session.detector, scores);
  session.phase = mapPhase(result.phase, session.phase);
  const why = scores.reasons.length ? scores.reasons.join(', ') : 'no keyword';
  let action = 'Kept listening.';
  if (result.becameHuman) action = 'Live person. Saying hello and calling the BPO agent.';
  else if (session.phase === 'HOLD') action = 'Stayed on hold. The BPO phone does not ring.';
  else if (session.phase === 'IVR') action = 'Stayed quiet through the menu.';
  note(session, clean, session.phase, why, action, scores);
  log(session, `Phase ${session.phase} (${why})`);

  if (!result.becameHuman) return;

  session.greeted = true;
  session.phase = 'ENGAGING';
  const greeting = say(session, GREETING, hooks).then(async () => {
    session.greetingDone = true;
    if (hooks.onGreetingDone) await hooks.onGreetingDone();
  });
  const dial = hooks.beginHandoff ? hooks.beginHandoff() : Promise.resolve();
  await Promise.all([greeting, dial]);
}
