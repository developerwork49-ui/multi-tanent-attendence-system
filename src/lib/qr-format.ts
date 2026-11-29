/** What the QR code on a student card encodes (safe for the browser: no Node APIs). */
export const QR_PREFIX = "ATT1:";

export function qrPayload(token: string): string {
  return `${QR_PREFIX}${token}`;
}

/** Extracts the token from scanned text (accepts with or without the prefix). */
export function tokenFromScan(raw: string): string | null {
  const s = raw.trim();
  const t = s.startsWith(QR_PREFIX) ? s.slice(QR_PREFIX.length) : s;
  return /^[A-Za-z0-9_-]{16,64}$/.test(t) ? t : null;
}
