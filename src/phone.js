/** Keep a number in E.164. Accepts spaces and punctuation. */
export function normalizePhone(raw) {
  const compact = String(raw ?? '').trim().replace(/[^\d+]/g, '');
  if (!compact.startsWith('+') || compact.length < 8 || compact.length > 16) {
    throw new Error('Use a full phone number such as +13105551212.');
  }
  return compact;
}
