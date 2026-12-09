export const GREETING =
  'Hi, thank you for taking the call. Please stay with me while I connect our representative.';

/** Used when the language model is unavailable. One short, polite bridge line. */
export function fallbackReply(transcript) {
  const t = String(transcript ?? '').toLowerCase();
  if (/how are you/.test(t)) {
    return "I'm doing well, thank you. Our representative is joining now.";
  }
  if (/who (?:is this|am i speaking)|your name|what company|where are you calling/.test(t)) {
    return 'This is the provider office. I am connecting our representative now.';
  }
  if (/hold on|one moment|can you hold|please hold/.test(t)) {
    return 'Yes, please stay with me. Our representative is coming on the line.';
  }
  if (/help you|can i help|may i help/.test(t)) {
    return 'Hi, thank you. Please stay on the line while our representative joins.';
  }
  return 'Thank you. Our representative will be with you in just a moment.';
}

export function clipSentence(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return fallbackReply('');
  const sentence = clean.split(/(?<=[.!?])\s/)[0];
  return sentence.slice(0, 180);
}
