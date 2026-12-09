import { fallbackReply } from './bridge.js';

/** Local-only mode: no external LLM calls. */
export async function classifyUtterance() {
  return null;
}

export async function replyWithSense(transcript) {
  return fallbackReply(transcript);
}
