import { fallbackReply } from './bridge.js';
import { transcribeLocalWhisper } from './local-whisper.js';
import { speakText } from './speak.js';
import { handleCallerText } from './turn.js';
import { log } from './sessions.js';
import { triggerAlertCall } from './twilio-voice.js';

export function formatTimestamp(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(s / 60);
  const secs = String(s % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export async function analyzeRecording({ buffer, filename }) {
  const { model, segments } = await transcribeLocalWhisper(buffer, filename);
  return {
    engine: `local-whisper (${model})`,
    segments: Array.isArray(segments) ? segments : [],
  };
}

export async function processRecordingSession(session, { buffer, filename, targetNumber }) {
  try {
    session.phase = 'LISTENING';
    log(session, `Uploaded recording "${filename}" (${Math.round(buffer.length / 1024)} KB). Transcribing locally with Whisper...`);

    const { engine, segments } = await analyzeRecording({ buffer, filename });
    log(session, `Transcription complete via ${engine}: found ${segments.length} segment(s).`);

    if (!segments.length) {
      session.phase = 'ENDED';
      log(session, 'No speech detected in the uploaded recording.', 'warn');
      return;
    }

    let humanAlerted = false;

    for (const seg of segments) {
      const text = String(seg.text || '').trim();
      if (!text) continue;
      const ts = formatTimestamp(seg.start);

      const voice = seg.voice;
      const voiceNote = voice ? ` voice ${voice.score}` : '';
      log(session, `[${ts}] "${text}"${voiceNote}`);

      await handleCallerText(session, text, {
        acoustic: async () => voice || null,
        speak: async (line) => {
          speakText(line, 'ai').catch(() => {});
        },
        sendDigit: async (digit) => {
          log(session, `[${ts}] IVR menu detected — would press ${digit} and keep listening.`);
        },
        classify: async () => null,
        reply: async (heard) => fallbackReply(heard),
        beginHandoff: async () => {
          if (humanAlerted) return;
          humanAlerted = true;
          log(
            session,
            `ALERT: Human voice detected at ${ts}! Triggering call to ${targetNumber}.`,
            'alert',
          );
          try {
            await triggerAlertCall(
              session,
              targetNumber,
              `Alert. A live human voice was detected at ${ts} in the uploaded recording. Connecting you now.`,
            );
          } catch (error) {
            log(session, `Could not place Twilio call to ${targetNumber}: ${error.message}`, 'error');
          }
        },
      });

      if (humanAlerted) break;
    }

    if (!humanAlerted) {
      session.phase = 'ENDED';
      log(session, 'Recording finished. No human voice detected (only IVR/hold).');
    }
  } catch (error) {
    session.phase = 'ERROR';
    session.error = error.message;
    log(session, `Recording analysis failed: ${error.message}`, 'error');
  }
}
