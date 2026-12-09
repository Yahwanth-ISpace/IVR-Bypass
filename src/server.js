import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { appReady, config } from './config.js';
import { normalizePhone } from './phone.js';
import { createSession, getSession, listSessions, log, view } from './sessions.js';
import { handleCallerText } from './turn.js';
import { fallbackReply } from './bridge.js';
import { playKeypadTone, speakText } from './speak.js';
import { attachMediaSocket } from './media.js';
import { acceptWebSocket } from './websocket.js';
import { processRecordingSession } from './recording.js';
import {
  beginHandoff,
  bpoTwiml,
  hangupSession,
  incomingTwiml,
  monitorTwiml,
  onBpoStatus,
  onTpaStatus,
  sessionFrom,
  silenceTwiml,
  startMonitorCall,
} from './twilio-voice.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

function send(res, status, body, type = 'application/json') {
  const payload = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function xml(res, status, body) {
  send(res, status, body, 'text/xml');
}

async function readBuffer(req, maxBytes = 20 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Audio file is too large (max 20 MB).');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readBody(req) {
  return (await readBuffer(req)).toString();
}

function parseBody(req, raw) {
  const type = String(req.headers['content-type'] || '');
  if (type.includes('application/json')) {
    return raw ? JSON.parse(raw) : {};
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const route = `${req.method} ${url.pathname}`;
  try {
    if (route === 'GET /' || route === 'GET /index.html') {
      const html = fs.readFileSync(path.join(publicDir, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (route === 'GET /api/health') {
      send(res, 200, { ok: true, ready: appReady() });
      return;
    }
    if (route === 'GET /api/config') {
      send(res, 200, {
        ready: appReady(),
        publicBaseUrl: config.publicBaseUrl || null,
        twilioFrom: config.twilio.from || null,
        defaultTpa: config.defaultTpa || '',
        defaultBpo: config.defaultBpo || '',
        pressEnglish: config.pressEnglish,
        port: config.port,
      });
      return;
    }
    if (route === 'GET /api/sessions') {
      send(res, 200, listSessions().map(view));
      return;
    }

    const sessionMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)(\/events|\/hear|\/hangup)?$/);
    if (req.method === 'GET' && sessionMatch && !sessionMatch[2]) {
      const session = getSession(sessionMatch[1]);
      if (!session) return send(res, 404, { error: 'Session not found.' });
      return send(res, 200, view(session));
    }
    if (req.method === 'GET' && sessionMatch?.[2] === '/events') {
      const session = getSession(sessionMatch[1]);
      if (!session) return send(res, 404, { error: 'Session not found.' });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const push = () => res.write(`data: ${JSON.stringify(view(session))}\n\n`);
      push();
      session.listeners.add(push);
      req.on('close', () => session.listeners.delete(push));
      return undefined;
    }

    if (route === 'POST /api/sessions/upload') {
      try {
        const bpoRaw = url.searchParams.get('bpoNumber') || config.defaultBpo;
        const targetNumber = normalizePhone(bpoRaw);
        const filename = url.searchParams.get('filename') || 'recording.wav';
        const mimeType = String(req.headers['content-type'] || 'audio/wav').split(';')[0].trim();
        const buffer = await readBuffer(req);
        if (!buffer.length) {
          return send(res, 400, { error: 'Please upload a non-empty audio file.' });
        }
        const session = createSession({
          tpaNumber: `upload:${filename}`,
          bpoNumber: targetNumber,
          source: 'upload',
        });
        send(res, 201, view(session));
        processRecordingSession(session, { buffer, filename, mimeType, targetNumber });
      } catch (error) {
        send(res, 400, { error: error.message });
      }
      return;
    }

    const raw = req.method === 'POST' ? await readBody(req) : '';
    const body = req.method === 'POST' ? parseBody(req, raw) : {};

    if (route === 'POST /api/sessions') {
      let session = null;
      try {
        session = createSession({
          tpaNumber: normalizePhone(body.tpaNumber || config.defaultTpa),
          bpoNumber: normalizePhone(body.bpoNumber || config.defaultBpo),
          source: 'dashboard',
        });
        log(session, 'Monitor requested from the dashboard');
        await startMonitorCall(session);
        send(res, 201, view(session));
      } catch (error) {
        if (session) {
          session.phase = 'ERROR';
          session.error = error.message;
          log(session, error.message, 'error');
          send(res, 400, { ...view(session), error: error.message });
        } else {
          send(res, 400, { error: error.message });
        }
      }
      return;
    }

    if (route === 'POST /api/demo-voice') {
      const text = String(body.text || '');
      if (body.tone) await playKeypadTone();
      else await speakText(text, body.who === 'ai' ? 'ai' : 'tpa');
      res.writeHead(204);
      res.end();
      return;
    }

    if (route === 'POST /api/sessions/demo') {
      const session = createSession({
        tpaNumber: normalizePhone(body.tpaNumber || config.defaultTpa || '+10000000000'),
        bpoNumber: normalizePhone(body.bpoNumber || config.defaultBpo || '+10000000001'),
        source: 'demo',
      });
      log(session, 'Rehearsal started. No phone call will be placed.');
      send(res, 201, view(session));
      return;
    }

    if (req.method === 'POST' && sessionMatch?.[2] === '/hear') {
      const session = getSession(sessionMatch[1]);
      if (!session) return send(res, 404, { error: 'Session not found.' });
      if (session.source !== 'demo') {
        return send(res, 400, { error: 'Transcript rehearsal is only for demo sessions.' });
      }
      const text = String(body.text || '').trim();
      if (!text) return send(res, 400, { error: 'Text is required.' });
      await handleCallerText(session, text, {
        speak: async () => {},
        sendDigit: async (digit) => {
          log(session, `Rehearsal: would send keypad digit ${digit}, then keep listening.`);
        },
        classify: async () => null,
        reply: async (heard) => fallbackReply(heard),
        beginHandoff: () => beginHandoff(session),
      });
      return send(res, 200, view(session));
    }

    if (req.method === 'POST' && sessionMatch?.[2] === '/hangup') {
      const session = getSession(sessionMatch[1]);
      if (!session) return send(res, 404, { error: 'Session not found.' });
      if (session.source === 'demo') {
        session.phase = 'ENDED';
        log(session, 'Rehearsal closed');
        return send(res, 200, view(session));
      }
      await hangupSession(session);
      return send(res, 200, view(session));
    }

    if (route === 'POST /voice/incoming') {
      if (!config.defaultTpa) {
        xml(res, 200, incomingTwiml('The TPA number is not configured on this monitor.'));
        return;
      }
      try {
        const session = createSession({
          tpaNumber: normalizePhone(config.defaultTpa),
          bpoNumber: normalizePhone(body.From),
          source: 'inbound',
        });
        log(session, `BPO ${session.bpoNumber} called the plugin. They can hang up.`);
        xml(
          res,
          200,
          incomingTwiml('IVR monitor started. You can hang up. We will call you when a person answers.'),
        );
        startMonitorCall(session).catch((error) => {
          session.phase = 'ERROR';
          session.error = error.message;
          log(session, error.message, 'error');
        });
      } catch {
        xml(res, 200, incomingTwiml('The caller number could not be used as a callback.'));
      }
      return;
    }

    if (route === 'POST /voice/monitor') {
      const session = sessionFrom(req.url);
      xml(
        res,
        200,
        session ? monitorTwiml(session.id) : incomingTwiml('This monitor session is no longer active.'),
      );
      return;
    }
    if (route === 'POST /voice/bpo') {
      const session = sessionFrom(req.url);
      xml(res, 200, session ? bpoTwiml(session) : incomingTwiml('This handoff is no longer active.'));
      return;
    }
    if (route === 'POST /voice/silence') {
      xml(res, 200, silenceTwiml());
      return;
    }
    if (route === 'POST /voice/tpa-status') {
      const session = sessionFrom(req.url);
      if (session) onTpaStatus(session, String(body.CallStatus || ''));
      res.writeHead(204);
      res.end();
      return;
    }
    if (route === 'POST /voice/bpo-status') {
      const session = sessionFrom(req.url);
      if (session) await onBpoStatus(session, String(body.CallStatus || ''));
      res.writeHead(204);
      res.end();
      return;
    }

    send(res, 404, { error: 'Not found.' });
  } catch (error) {
    if (!res.headersSent) send(res, 500, { error: error.message });
    else res.end();
  }
});

server.on('upgrade', (request, socket) => {
  const url = new URL(request.url || '/', 'http://localhost');
  if (url.pathname !== '/media') {
    socket.destroy();
    return;
  }
  const ws = acceptWebSocket(request, socket);
  if (ws) attachMediaSocket(ws, request.url || '/media');
});

server.listen(config.port, () => {
  console.log(`IVR Bypass monitor at http://localhost:${config.port}`);
  if (!config.publicBaseUrl) {
    console.log('PUBLIC_BASE_URL is empty. Live calls stay disabled until a public HTTPS tunnel is set.');
  }
});
