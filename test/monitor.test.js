import assert from 'node:assert/strict';
import test from 'node:test';
import { mulawDecode, mulawToWav } from '../src/audio.js';
import {
  createDetector,
  englishDigit,
  isDecisive,
  reduceDetector,
  scoreTranscript,
} from '../src/detect.js';
import { fallbackReply } from '../src/bridge.js';
import { normalizePhone } from '../src/phone.js';
import { createSession } from '../src/sessions.js';
import { handleCallerText } from '../src/turn.js';

test('µ-law silence decodes to PCM zero and wraps in a wav header', () => {
  assert.equal(mulawDecode(0xff), 0);
  const wav = mulawToWav(Buffer.from([0xff, 0xff]));
  assert.equal(wav.length, 44 + 4);
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
});

test('phone numbers must be E.164', () => {
  assert.equal(normalizePhone('+1 (310) 555-1212'), '+13105551212');
  assert.throws(() => normalizePhone('3105551212'), /full phone number/);
});

test('english menu digit is captured once', () => {
  assert.equal(englishDigit('For English, press 1. For Spanish, press 2.'), '1');
  assert.equal(englishDigit('Press 2 for English.'), '2');
  assert.equal(englishDigit('Press 3 for claims status.'), null);
});

test('IVR menu, then please-wait hold, then a live person', () => {
  const detector = createDetector();

  const menu = reduceDetector(
    detector,
    scoreTranscript('Thank you for calling. For English press 1. Please listen carefully.'),
  );
  assert.equal(menu.phase, 'IVR');
  assert.equal(menu.becameHuman, false);

  const hold = reduceDetector(
    detector,
    scoreTranscript('Please wait on the line. Your call is important to us.'),
  );
  assert.equal(hold.phase, 'HOLD');
  assert.equal(detector.sawHold, true);

  const hello = reduceDetector(detector, scoreTranscript('Hello?'));
  assert.equal(hello.becameHuman, true);
  assert.equal(hello.phase, 'HUMAN');
  assert.equal(isDecisive(scoreTranscript('Hello?'), detector), true);
});

test('a recorded IVR hello is not treated as a person', () => {
  const detector = createDetector();
  const turn = reduceDetector(
    detector,
    scoreTranscript('Hello and thank you for calling. For English press 1.'),
  );
  assert.equal(turn.phase, 'IVR');
  assert.equal(turn.becameHuman, false);
});

test('rehearsal greets the person and would dial the BPO', async () => {
  const session = createSession({
    tpaNumber: '+13105550100',
    bpoNumber: '+13105550199',
    source: 'demo',
  });
  const digits = [];
  const hooks = {
    speak: async () => {},
    sendDigit: async (digit) => digits.push(digit),
    reply: async (heard) => fallbackReply(heard),
    beginHandoff: async () => {
      session.phase = 'CALLING_BPO';
    },
  };

  await handleCallerText(
    session,
    'Thank you for calling. For English press 1.',
    hooks,
  );
  assert.deepEqual(digits, ['1']);
  assert.equal(session.greeted, false);

  await handleCallerText(
    session,
    'Please wait on the line. Your call is important to us.',
    hooks,
  );
  assert.equal(session.phase, 'HOLD');

  await handleCallerText(
    session,
    'Hi, this is Megan. How can I help you today?',
    hooks,
  );
  assert.equal(session.greeted, true);
  assert.equal(session.phase, 'CALLING_BPO');
  assert.match(session.transcript.map((line) => line.text).join(' '), /Hi, thank you for taking the call/);

  await handleCallerText(session, 'Who is this?', hooks);
  assert.equal(session.bridgeTurns, 1);
  assert.match(session.transcript.at(-1).text, /provider office/);
});
