import QRCode from "qrcode";

/*
 * Draws the student ID card on a canvas, in the browser. Pure drawing:
 * no network, so the photo never leaves the device.
 */

/** What is printed on the card. */
export type CardFace = { fullName: string; className: string | null; rollNo: string | null; schoolName: string; qr: string };

/** ID-1 / CR80 card (85.6 x 54 mm). Drawn in 1012 x 638 units (300 dpi) at 2x = 600 dpi for sharp printing. */
export const W = 1012;
export const H = 638;
export const SCALE = 2;
const NAVY = "#1e3a8a";
const INK = "#0f172a";
const MUTED = "#64748b";
const LINE = "#cbd5e1";

/** Largest font size (down to `min`) at which the text fits; returns the text, shortened with … if needed. */
function fit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, start: number, min: number, weight: number, family: string): string {
  let size = start;
  for (; size > min; size -= 2) {
    ctx.font = `${weight} ${size}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) return text;
  }
  ctx.font = `${weight} ${min}px ${family}`;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
  return t === text ? t : `${t.trimEnd()}…`;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Small spaced capitals, e.g. field labels. */
function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, family: string, size = 15, color = MUTED) {
  ctx.font = `600 ${size}px ${family}`;
  ctx.fillStyle = color;
  ctx.letterSpacing = "1.5px";
  ctx.fillText(text, x, y);
  ctx.letterSpacing = "0px";
}

/** The attendance QR code, with whole-pixel modules so scanners read it reliably. */
function drawQr(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number) {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  const n = modules.size + 4; // 2-module quiet zone on each side
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const box = Math.round(size * SCALE);
  const cell = Math.floor(box / n);
  const ox = Math.round(x * SCALE) + Math.floor((box - cell * n) / 2);
  const oy = Math.round(y * SCALE) + Math.floor((box - cell * n) / 2);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(Math.round(x * SCALE), Math.round(y * SCALE), box, box);
  ctx.fillStyle = "#000000";
  for (let r = 0; r < modules.size; r++)
    for (let c = 0; c < modules.size; c++) if (modules.get(r, c)) ctx.fillRect(ox + (c + 2) * cell, oy + (r + 2) * cell, cell, cell);
  ctx.restore();
}

export function drawCard(canvas: HTMLCanvasElement, card: CardFace, photo: HTMLImageElement | null, family: string) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.textBaseline = "alphabetic";

  // White card, clipped to rounded corners.
  roundRect(ctx, 1, 1, W - 2, H - 2, 26);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.save();
  ctx.clip();

  // Header: thin navy band, light panel with the school name.
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, W, 12);
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(0, 12, W, 116);
  ctx.fillStyle = "#e2e8f0";
  ctx.fillRect(0, 128, W, 2);
  ctx.fillStyle = NAVY;
  ctx.fillText(fit(ctx, card.schoolName, W - 80, 40, 24, 700, family), 40, 72);
  label(ctx, "STUDENT IDENTITY CARD", 40, 106, family, 17, "#475569");

  // Photo (cover-cropped into the frame).
  const px = 40;
  const py = 156;
  const pw = 232;
  const ph = 292;
  ctx.save();
  roundRect(ctx, px, py, pw, ph, 10);
  ctx.clip();
  if (photo) {
    const scale = Math.max(pw / photo.naturalWidth, ph / photo.naturalHeight);
    const sw = pw / scale;
    const sh = ph / scale;
    ctx.drawImage(photo, (photo.naturalWidth - sw) / 2, (photo.naturalHeight - sh) / 2, sw, sh, px, py, pw, ph);
  } else {
    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(px, py, pw, ph);
    ctx.textAlign = "center";
    label(ctx, "PHOTO", px + pw / 2, py + ph / 2 + 6, family, 16, "#94a3b8");
    ctx.textAlign = "left";
  }
  ctx.restore();
  roundRect(ctx, px, py, pw, ph, 10);
  ctx.lineWidth = 2;
  ctx.strokeStyle = LINE;
  ctx.stroke();

  // Details (read-only, from the school's records).
  const dx = 302;
  const qrX = 782;
  const qrY = 160;
  const qrSize = 190;
  const dw = qrX - 24 - dx;
  const value = (text: string, x: number, y: number, width: number, size: number, weight = 700) => {
    ctx.fillStyle = INK;
    ctx.fillText(fit(ctx, text, width, size, 18, weight, family), x, y);
  };
  label(ctx, "NAME", dx, 182, family);
  value(card.fullName, dx, 222, dw, 34);
  label(ctx, "CLASS", dx, 274, family);
  value(card.className ?? "—", dx, 310, 220, 28);
  label(ctx, "ROLL NO.", dx + 240, 274, family);
  value(card.rollNo ?? "—", dx + 240, 310, dw - 240, 28);
  label(ctx, "SCHOOL", dx, 362, family);
  value(card.schoolName, dx, 396, dw, 24, 600);

  // Attendance QR code.
  drawQr(ctx, card.qr, qrX, qrY, qrSize);
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(qrX, qrY, qrSize, qrSize);
  ctx.textAlign = "center";
  ctx.font = `500 15px ${family}`;
  ctx.fillStyle = MUTED;
  ctx.fillText("Scan for attendance", qrX + qrSize / 2, qrY + qrSize + 26);
  ctx.textAlign = "left";

  // Footer: issue date and validity, signature line.
  ctx.fillStyle = "#e2e8f0";
  ctx.fillRect(40, 474, W - 80, 2);
  const issued = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date());
  ctx.font = `600 17px ${family}`;
  ctx.fillStyle = "#334155";
  ctx.fillText(`Issued: ${issued}`, 40, 518);
  ctx.font = `500 16px ${family}`;
  ctx.fillStyle = MUTED;
  ctx.fillText("Valid for the current academic year.", 40, 546);
  ctx.fillText("If found, please return to the school office.", 40, 572);
  ctx.fillStyle = INK;
  ctx.fillRect(650, 546, 322, 1.5);
  ctx.textAlign = "center";
  ctx.font = `500 15px ${family}`;
  ctx.fillStyle = MUTED;
  ctx.fillText("Principal's signature", 811, 572);
  ctx.textAlign = "left";

  // Bottom navy band.
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, H - 12, W, 12);
  ctx.restore();

  // Outer border.
  roundRect(ctx, 1, 1, W - 2, H - 2, 26);
  ctx.lineWidth = 2;
  ctx.strokeStyle = LINE;
  ctx.stroke();
}

