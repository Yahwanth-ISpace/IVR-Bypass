# IVR Bypass

A small Twilio voice plugin that sits on a TPA call so a BPO agent does not have to.

The agent places the call from this monitor, or dials the Twilio number, and hangs up. The monitor stays on the TPA line. It stays quiet through the IVR. When the IVR says to wait on the line, it keeps waiting. When a person speaks, it says hello, answers just enough to keep them there, and rings the BPO agent into the same call. The AI then goes silent.

This app is separate from EVA. It reads the same Twilio, OpenAI, Gemini, and ElevenLabs keys.

## Call path

1. The monitor dials the TPA from `TWILIO_PHONE_NUMBER`.
2. Twilio streams the audio to this app.
3. Speech is transcribed and scored as IVR, hold, or a live person.
4. If the menu says “for English, press N”, the app sends that digit once and keeps listening.
5. Hold announcements do not ring the BPO phone.
6. On a live person, ElevenLabs says: “Hi, thank you for taking the call…”
7. The app dials `IVR_AGENT_PHONE_NUMBER` (or the phone that called the plugin).
8. When that agent answers, both legs join a conference and the AI stops.

Inbound plugin: set the Twilio number’s voice webhook to `POST {PUBLIC_BASE_URL}/voice/incoming`. The caller hears that they can hang up, and is called back when a person answers. The TPA number for that path is `TWILIO_IVR_PHONE_NUMBER`.

## Run

```bash
cd IVR_Bypass
node --test
node src/server.js
```

The app uses Node’s built-in HTTP, WebSocket, and fetch clients, so there is no install step.

Open http://localhost:3100.

Live calls need a public HTTPS URL because Twilio must reach `/voice/*` and the media websocket:

```bash
cloudflared tunnel --url http://localhost:3100
```

Put that `https://…` origin in `PUBLIC_BASE_URL` and restart. The dashboard rehearsal buttons do not place a call.

`.env` is already filled from the EVA backend environment. Do not commit it.
