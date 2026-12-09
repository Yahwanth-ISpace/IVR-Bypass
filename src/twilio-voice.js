import { config, mediaStreamUrl } from './config.js';
import { getSession, log } from './sessions.js';

function accountUrl(path) {
  return `https://api.twilio.com/2010-04-01/Accounts/${config.twilio.sid}${path}`;
}

function xml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function twilioPost(url, fields) {
  if (!config.twilio.sid || !config.twilio.token) {
    throw new Error('Twilio account SID or auth token is missing.');
  }
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (Array.isArray(value)) {
      for (const item of value) body.append(key, item);
    } else if (value !== undefined && value !== null) {
      body.append(key, String(value));
    }
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.twilio.sid}:${config.twilio.token}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Twilio ${response.status}: ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : {};
}

function conferenceTwiml(session, intro) {
  const say = intro ? `<Say voice="Polly.Joanna">${xml(intro)}</Say>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${say}<Dial><Conference beep="false" startConferenceOnEnter="true" endConferenceOnExit="true" waitUrl="${xml(`${config.publicBaseUrl}/voice/silence`)}" waitMethod="POST">${xml(session.room)}</Conference></Dial></Response>`;
}

export function silenceTwiml() {
  return '<?xml version="1.0" encoding="UTF-8"?><Response><Pause length="40"/></Response>';
}

export function monitorTwiml(sessionId) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="${xml(mediaStreamUrl(sessionId))}"/></Connect></Response>`;
}

export function bpoTwiml(session) {
  return conferenceTwiml(session, 'A representative is live. Connecting you now.');
}

export function incomingTwiml(message) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna">${xml(message)}</Say><Hangup/></Response>`;
}

export async function startMonitorCall(session) {
  if (!config.publicBaseUrl) {
    throw new Error('Set PUBLIC_BASE_URL to the public HTTPS address of this app.');
  }
  if (!config.twilio.from) throw new Error('TWILIO_PHONE_NUMBER is not set.');
  const call = await twilioPost(accountUrl('/Calls.json'), {
    To: session.tpaNumber,
    From: config.twilio.from,
    Url: `${config.publicBaseUrl}/voice/monitor?session=${encodeURIComponent(session.id)}`,
    Method: 'POST',
    StatusCallback: `${config.publicBaseUrl}/voice/tpa-status?session=${encodeURIComponent(session.id)}`,
    StatusCallbackMethod: 'POST',
    StatusCallbackEvent: ['answered', 'completed'],
  });
  session.callSid = call.sid;
  log(session, `Dialing TPA ${session.tpaNumber} (${call.sid})`);
  return call;
}

export async function sendDigits(session, digit) {
  if (!session.callSid) throw new Error('The TPA call is not up yet.');
  const twiml = `<?xml version="1.0" encoding="UTF-8"?><Response><Play digits="${xml(digit)}"/><Connect><Stream url="${xml(mediaStreamUrl(session.id))}"/></Connect></Response>`;
  await twilioPost(accountUrl(`/Calls/${session.callSid}.json`), { Twiml: twiml });
  session.ignoreAudioUntil = Date.now() + 2500;
  session.audioBuffer = Buffer.alloc(0);
}

export async function beginHandoff(session) {
  if (session.handoffStarted || session.source === 'demo') {
    if (session.source === 'demo') {
      session.phase = 'CALLING_BPO';
      log(session, `Rehearsal only. A live call would dial the BPO at ${session.bpoNumber}.`);
    }
    return;
  }
  if (session.bpoAttempts >= 2) {
    log(session, 'Stopped dialing the BPO after two attempts.', 'warn');
    return;
  }
  session.handoffStarted = true;
  session.bpoAttempts += 1;
  session.phase = 'CALLING_BPO';
  log(session, `Calling the BPO at ${session.bpoNumber}`);
  const call = await twilioPost(accountUrl('/Calls.json'), {
    To: session.bpoNumber,
    From: config.twilio.from,
    Url: `${config.publicBaseUrl}/voice/bpo?session=${encodeURIComponent(session.id)}`,
    Method: 'POST',
    StatusCallback: `${config.publicBaseUrl}/voice/bpo-status?session=${encodeURIComponent(session.id)}`,
    StatusCallbackMethod: 'POST',
    StatusCallbackEvent: ['answered', 'completed'],
  });
  session.bpoCallSid = call.sid;
  log(session, `BPO leg started (${call.sid})`);
}

export async function triggerAlertCall(session, toNumber, message) {
  if (!config.twilio.from) throw new Error('TWILIO_PHONE_NUMBER is not set.');
  const spoken =
    message || 'Alert. A live human voice was detected on the monitored recording. Connecting you now.';
  const twiml = `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna">${xml(spoken)}</Say></Response>`;
  session.handoffStarted = true;
  session.bpoAttempts += 1;
  session.phase = 'CALLING_BPO';
  log(session, `Triggering Twilio call to ${toNumber}...`);
  const call = await twilioPost(accountUrl('/Calls.json'), {
    To: toNumber,
    From: config.twilio.from,
    Twiml: twiml,
  });
  session.bpoCallSid = call.sid;
  log(session, `Call triggered to ${toNumber} (Call SID: ${call.sid})`, 'alert');
  return call;
}

export async function maybeBridge(session) {
  if (session.bridged || session.source === 'demo') return;
  if (!session.bpoAnswered || !session.greetingDone || !session.callSid) return;
  session.bridged = true;
  session.phase = 'LIVE';
  await twilioPost(accountUrl(`/Calls/${session.callSid}.json`), {
    Twiml: conferenceTwiml(session, session.unspoken || ''),
  });
  log(session, 'BPO is on the call. The AI is silent and the agent has the TPA representative.');
}

export async function onBpoStatus(session, status) {
  if (status === 'in-progress') {
    session.bpoAnswered = true;
    log(session, 'BPO answered');
    await maybeBridge(session);
    return;
  }
  if (['busy', 'no-answer', 'failed', 'canceled'].includes(status)) {
    log(session, `BPO call ended with ${status}`, 'warn');
    session.handoffStarted = false;
    session.bpoAnswered = false;
    if (session.bpoAttempts < 2 && session.phase !== 'ENDED') {
      await beginHandoff(session);
    }
    return;
  }
  if (status === 'completed' && session.phase === 'LIVE') {
    session.phase = 'ENDED';
    log(session, 'Call completed');
  }
}

export function onTpaStatus(session, status) {
  if (status === 'in-progress' && session.phase === 'DIALING') {
    session.phase = 'LISTENING';
    log(session, 'TPA answered. Listening for the IVR, then hold, then a person.');
    return;
  }
  if (['busy', 'no-answer', 'failed', 'canceled', 'completed'].includes(status)) {
    if (session.phase !== 'LIVE') {
      session.phase = 'ENDED';
      log(session, `TPA call ${status}`);
    } else if (status === 'completed') {
      session.phase = 'ENDED';
      log(session, 'TPA hung up');
    }
  }
}

export async function hangupSession(session) {
  const sids = [session.callSid, session.bpoCallSid].filter(Boolean);
  await Promise.all(
    sids.map((sid) =>
      twilioPost(accountUrl(`/Calls/${sid}.json`), { Status: 'completed' }).catch(() => null),
    ),
  );
  session.phase = 'ENDED';
  log(session, 'Hung up');
}

export function sessionFrom(reqUrl) {
  const sessionId = new URL(reqUrl, 'http://localhost').searchParams.get('session');
  return getSession(sessionId || '');
}
