/**
 * Keyword layer for the BPO wait problem:
 * menus and "please wait on the line" stay quiet; a live person opens the handoff.
 */

const RULES = [
  {
    id: 'menu',
    re: /press\s+(?:the\s+)?\d|say or press|main menu|following options|to hear (?:these )?options|listen carefully/i,
    kind: 'ivr',
    w: 24,
  },
  {
    id: 'language',
    re: /for english|for spanish|para espa|oprima|presione/i,
    kind: 'ivr',
    w: 20,
  },
  {
    id: 'recorded',
    re: /(?:all\s+)?calls?\s+(?:are|may be|will be|is being)\s+(?:recorded|monitored)|quality\s+(?:assurance|purposes)|voice response system|automated\s+(?:system|assistant|service|voice)|virtual assistant|reference number will be provided/i,
    kind: 'ivr',
    w: 24,
  },
  {
    id: 'keypad',
    re: /enter your|using your (?:keypad|telephone)|followed by the pound|member id|identification number|date of birth|social security|in a few words|say or enter|tell me (?:why|what) you(?:'re| are) calling/i,
    kind: 'ivr',
    w: 20,
  },
  {
    id: 'ivr-hello',
    re: /thank you for calling|please listen carefully|business hours|office is (?:now )?closed|your call has been forwarded/i,
    kind: 'ivr',
    w: 22,
  },
  {
    id: 'hold',
    re: /please (?:hold|wait|remain on the line|stay on the line)|wait on the line|your call is important|next available (?:agent|representative)|all (?:of )?our (?:agents|representatives)|estimated wait|someone will be with you|thank you for (?:holding|your patience)|please continue to hold|a representative will be with you|stay on the line|transfer(?:ring)? you|connect(?:ing)? you (?:to|with)|one moment please|let me (?:transfer|connect) you/i,
    kind: 'hold',
    w: 26,
  },
  {
    id: 'human-help',
    re: /how (?:can|may) i help|what can i (?:help|do) for you|who am i speaking with|how are you(?: doing| today)?/i,
    kind: 'human',
    w: 30,
  },
  {
    id: 'human-intro',
    re: /\bmy name is\b|\bthis is\b[\w\s'.]{0,32}\b(?:from|with|at|in)\b|\bspeaking\b/i,
    kind: 'human',
    w: 24,
  },
  {
    id: 'human-short',
    re: /^(yes|yeah|yep|speaking|go ahead|this is she|this is he)[.!?]?$/i,
    kind: 'human',
    w: 18,
  },
  {
    id: 'human-greet',
    re: /\b(hi|hello|hey|good morning|good afternoon|good evening)\b/i,
    kind: 'human',
    w: 8,
  },
];

const HALLUCINATION =
  /^(thanks for watching\.?|thank you\.?|you\.?|bye\.?|subtitles by.*|\[.*\]|\.+)$/i;

export function createDetector() {
  return {
    phase: 'CONNECTING',
    ivrScore: 0,
    humanScore: 0,
    holdScore: 0,
    sawHold: false,
    sawIvr: false,
    // The first "how may I help" belongs to the IVR's reason-finding step.
    helpOffers: 0,
    // Set once the IVR announces it is transferring the caller to an agent.
    transferred: false,
  };
}

export function scoreTranscript(transcript) {
  const text = String(transcript ?? '').replace(/\s+/g, ' ').trim();
  const scores = { text, ivr: 0, human: 0, hold: 0, reasons: [] };
  if (!text || HALLUCINATION.test(text)) return scores;
  for (const rule of RULES) {
    if (rule.re.test(text)) {
      scores[rule.kind] += rule.w;
      scores.reasons.push(rule.id);
    }
  }
  return scores;
}

export function isDecisive(scores, detector) {
  if (!scores.text) return true;
  const words = scores.text.split(/\s+/).length;
  if (
    detector?.sawHold &&
    scores.human >= 8 &&
    scores.ivr < 10 &&
    scores.hold < 10 &&
    words <= 8
  ) {
    return true;
  }
  if (scores.hold >= 16 && scores.human < 18) return true;
  if (scores.ivr >= 18 && scores.human < 18) return true;
  if (scores.human >= 24 && scores.ivr < 14 && scores.hold < 16) return true;
  if (scores.ivr === 0 && scores.human === 0 && scores.hold === 0) return true;
  return false;
}

export function withLlm(scores, label) {
  const next = { ...scores, reasons: [...scores.reasons, `llm:${label}`] };
  if (label === 'human') next.human += 30;
  if (label === 'ivr') next.ivr += 24;
  if (label === 'hold') next.hold += 26;
  return next;
}

function clamp(n) {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * Fold one utterance into the detector.
 * Returns becameHuman only on the transition into HUMAN.
 */
export function reduceDetector(detector, scores) {
  if (detector.phase === 'HUMAN') {
    return { phase: 'HUMAN', becameHuman: false, reasons: scores.reasons };
  }

  detector.ivrScore = clamp(detector.ivrScore * 0.72 + scores.ivr);
  detector.humanScore = clamp(detector.humanScore * 0.65 + scores.human);
  detector.holdScore = clamp(detector.holdScore * 0.55 + scores.hold);
  if (scores.hold >= 16) detector.sawHold = true;
  if (scores.ivr >= 14) detector.sawIvr = true;
  if (scores.reasons.includes('human-help')) detector.helpOffers += 1;
  if (/transfer|connect you/i.test(scores.text)) detector.transferred = true;

  // A live person only appears after the IVR has finished: it collected the
  // reason, transferred the call, and put the caller on hold. "How may I help"
  // before that point is the IVR's own question, not an agent.
  const pastIvr = detector.sawHold && (detector.transferred || detector.helpOffers >= 2);
  const words = scores.text.split(/\s+/).filter(Boolean).length;
  const conversational =
    scores.human >= 20 ||
    (scores.human >= 8 && scores.ivr < 10 && scores.hold < 10 && words <= 14);
  // Acoustic score comes from pauses, pitch movement, room noise, and a pitch
  // shift away from the IVR voice. A strong shift after hold counts as leaving
  // the IVR even when the transfer line was not transcribed.
  const voiceHuman = (scores.voice || 0) >= 60;
  const pastQueue = detector.sawHold && (detector.transferred || detector.helpOffers >= 2 || voiceHuman);
  const humanNow = pastQueue && (conversational || voiceHuman);

  const notBlockedByIvr =
    scores.ivr < 14 || scores.human >= scores.ivr + 20 || (pastQueue && (scores.human >= 20 || voiceHuman));

  if (
    humanNow &&
    notBlockedByIvr &&
    (detector.sawHold || detector.humanScore >= 28 || scores.human >= 24)
  ) {
    detector.phase = 'HUMAN';
    return { phase: 'HUMAN', becameHuman: true, reasons: scores.reasons };
  }

  if (scores.hold >= 16 || (detector.sawHold && scores.human < 8 && scores.ivr < 20)) {
    detector.phase = 'HOLD';
    return { phase: 'HOLD', becameHuman: false, reasons: scores.reasons };
  }

  if (scores.ivr >= 14 || detector.sawIvr) {
    detector.phase = 'IVR';
    return { phase: 'IVR', becameHuman: false, reasons: scores.reasons };
  }

  return { phase: detector.phase, becameHuman: false, reasons: scores.reasons };
}

/** Capture "for English press 1" / "press 1 for English". */
export function englishDigit(text) {
  const t = String(text ?? '').toLowerCase();
  const forward = t.match(/for english(?:[^0-9]{0,24})press\s+(\d)/);
  if (forward) return forward[1];
  const reverse = t.match(/press\s+(\d)(?:[^a-z0-9]{0,24})for english/);
  if (reverse) return reverse[1];
  return null;
}
