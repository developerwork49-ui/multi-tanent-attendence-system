import QRCode from "qrcode";

/*
 * Draws the double-sided student ID card (portrait) on canvases, in the
 * browser. Pure drawing: no network, so the photo never leaves the device.
 *
 * Size: ID-1 card upright, 54 x 85.6 mm. Drawn in 638 x 1012 units
 * (300 dpi) at 2x = 600 dpi, so text and the QR code print sharply.
 */

/** What is printed on the card (front and back). */
export type CardFace = {
  fullName: string;
  className: string | null;
  rollNo: string | null;
  schoolName: string;
  qr: string;
  guardianName: string | null;
  guardianPhone: string | null;
  cnic: string;
};

export const W = 638;
export const H = 1012;
export const SCALE = 2;

const NAVY = "#1e3a8a";
const BLUE = "#2563eb";
const INK = "#0f172a";
const BODY = "#334155";
const MUTED = "#64748b";
const LINE = "#cbd5e1";

export const BACK_NOTE = "Please colour print of this ID Card. Attestation is mandatory. Bring CNIC and last qualification certificate.";

/* ---------------------------------------------------------------- helpers */

function setup(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  return ctx;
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

/** White card with rounded corners; everything after this is clipped to it. */
function cardBody(ctx: CanvasRenderingContext2D) {
  roundRect(ctx, 1, 1, W - 2, H - 2, 28);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.save();
  ctx.clip();
}

function cardBorder(ctx: CanvasRenderingContext2D) {
  ctx.restore();
  roundRect(ctx, 1, 1, W - 2, H - 2, 28);
  ctx.lineWidth = 2;
  ctx.strokeStyle = LINE;
  ctx.stroke();
}

/** Largest font size (down to `min`) at which the text fits; shortens with … if it never does. */
function fit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, start: number, min: number, weight: number, family: string): string {
  for (let size = start; size > min; size -= 2) {
    ctx.font = `${weight} ${size}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) return text;
  }
  ctx.font = `${weight} ${min}px ${family}`;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
  return t === text ? t : `${t.trimEnd()}…`;
}

/** Splits text into at most `maxLines` lines of `maxWidth` (current font); the last line is shortened with … if needed. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width <= maxWidth || !line) line = next;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = `${kept[maxLines - 1]} ${lines.slice(maxLines).join(" ")}`;
  while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last.trimEnd()}…`;
  return kept;
}

/** A title that may take two lines: tries large sizes first, wrapping when needed. */
function title(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, sizes: number[], weight: number, family: string): { lines: string[]; size: number } {
  for (const size of sizes) {
    ctx.font = `${weight} ${size}px ${family}`;
    const lines = wrap(ctx, text, maxWidth, 2);
    if (lines.length === 1 || (lines.length === 2 && !lines[1].endsWith("…"))) return { lines, size };
  }
  const size = sizes[sizes.length - 1];
  ctx.font = `${weight} ${size}px ${family}`;
  return { lines: wrap(ctx, text, maxWidth, 2), size };
}

function spaced(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, px: number) {
  ctx.letterSpacing = `${px}px`;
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

/* ---------------------------------------------------------------- front */

/** Curved header: a blue accent edge under a navy band. */
function topCurve(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = BLUE;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(W, 0);
  ctx.lineTo(W, 200);
  ctx.bezierCurveTo(W * 0.68, 262, W * 0.32, 176, 0, 244);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = NAVY;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(W, 0);
  ctx.lineTo(W, 186);
  ctx.bezierCurveTo(W * 0.68, 248, W * 0.32, 162, 0, 230);
  ctx.closePath();
  ctx.fill();
}

/** Matching curved band at the bottom. */
function bottomCurve(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = BLUE;
  ctx.beginPath();
  ctx.moveTo(0, H);
  ctx.lineTo(W, H);
  ctx.lineTo(W, H - 120);
  ctx.bezierCurveTo(W * 0.68, H - 66, W * 0.32, H - 150, 0, H - 92);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = NAVY;
  ctx.beginPath();
  ctx.moveTo(0, H);
  ctx.lineTo(W, H);
  ctx.lineTo(W, H - 106);
  ctx.bezierCurveTo(W * 0.68, H - 52, W * 0.32, H - 136, 0, H - 78);
  ctx.closePath();
  ctx.fill();
}

export function drawFront(canvas: HTMLCanvasElement, card: CardFace, photo: HTMLImageElement | null, family: string) {
  const ctx = setup(canvas);
  if (!ctx) return;
  cardBody(ctx);
  topCurve(ctx);

  // School name (one or two lines) and the card title, on the navy band.
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  const school = title(ctx, card.schoolName, W - 80, [36, 32, 28, 24], 700, family);
  const lineH = school.size * 1.18;
  const top = school.lines.length === 1 ? 82 : 66;
  school.lines.forEach((l, i) => ctx.fillText(l, W / 2, top + i * lineH));
  ctx.font = `600 18px ${family}`;
  ctx.fillStyle = "#bfdbfe";
  spaced(ctx, "STUDENT IDENTITY CARD", W / 2, top + (school.lines.length - 1) * lineH + 44, 3);

  // Large photo, centred (cover-cropped into a rounded frame).
  const pw = 300;
  const ph = 360;
  const px = (W - pw) / 2;
  const py = 262;
  ctx.save();
  roundRect(ctx, px, py, pw, ph, 22);
  ctx.clip();
  if (photo) {
    const scale = Math.max(pw / photo.naturalWidth, ph / photo.naturalHeight);
    const sw = pw / scale;
    const sh = ph / scale;
    ctx.drawImage(photo, (photo.naturalWidth - sw) / 2, (photo.naturalHeight - sh) / 2, sw, sh, px, py, pw, ph);
  } else {
    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(px, py, pw, ph);
    ctx.font = `600 18px ${family}`;
    ctx.fillStyle = "#94a3b8";
    spaced(ctx, "PHOTO", W / 2, py + ph / 2 + 6, 3);
  }
  ctx.restore();
  roundRect(ctx, px - 6, py - 6, pw + 12, ph + 12, 26);
  ctx.lineWidth = 4;
  ctx.strokeStyle = NAVY;
  ctx.stroke();

  // Name, class, roll no.
  ctx.fillStyle = INK;
  const name = title(ctx, card.fullName, W - 80, [40, 36, 32, 28], 800, family);
  const nameTop = 700;
  name.lines.forEach((l, i) => ctx.fillText(l, W / 2, nameTop + i * name.size * 1.15));
  const below = nameTop + (name.lines.length - 1) * name.size * 1.15;
  /** "Label  value", centred as one line; the value shrinks to fit. */
  const detail = (labelText: string, value: string, y: number) => {
    ctx.font = `600 24px ${family}`;
    const labelFont = ctx.font;
    const lw = ctx.measureText(`${labelText}  `).width;
    const v = fit(ctx, value, W - 120 - lw, 26, 18, 700, family);
    const valueFont = ctx.font;
    const vw = ctx.measureText(v).width;
    const start = W / 2 - (lw + vw) / 2;
    ctx.textAlign = "left";
    ctx.font = labelFont;
    ctx.fillStyle = MUTED;
    ctx.fillText(`${labelText}  `, start, y);
    ctx.font = valueFont;
    ctx.fillStyle = BODY;
    ctx.fillText(v, start + lw, y);
    ctx.textAlign = "center";
  };
  detail("Class:", card.className ?? "—", below + 58);
  detail("Roll No:", card.rollNo ?? "—", below + 100);

  bottomCurve(ctx);
  ctx.textAlign = "left";
  cardBorder(ctx);
}

/* ---------------------------------------------------------------- back */

export function drawBack(canvas: HTMLCanvasElement, card: CardFace, family: string) {
  const ctx = setup(canvas);
  if (!ctx) return;
  cardBody(ctx);

  // Simple header: the school name on a navy band.
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, W, 112);
  ctx.fillStyle = BLUE;
  ctx.fillRect(0, 112, W, 8);
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  const school = title(ctx, card.schoolName, W - 80, [30, 26, 22], 700, family);
  const lh = school.size * 1.15;
  const sy = school.lines.length === 1 ? 70 : 52;
  school.lines.forEach((l, i) => ctx.fillText(l, W / 2, sy + i * lh));
  ctx.textAlign = "left";

  // Details list.
  const rows: [string, string][] = [
    ["Name", card.fullName],
    ["Father Name", card.guardianName ?? "—"],
    ["CNIC", card.cnic],
    ["Course/Class", card.className ?? "—"],
    ["Phone No.", card.guardianPhone ?? "—"],
  ];
  const lx = 44;
  const vx = 232;
  let y = 182;
  for (const [k, v] of rows) {
    ctx.font = `700 22px ${family}`;
    ctx.fillStyle = INK;
    ctx.fillText(`${k}:`, lx, y);
    ctx.fillStyle = BODY;
    ctx.fillText(fit(ctx, v, W - 44 - vx, 23, 16, 500, family), vx, y);
    ctx.fillStyle = "#e2e8f0";
    ctx.fillRect(lx, y + 16, W - 88, 1.5);
    y += 56;
  }

  // QR code (middle, right) with a short explanation on the left.
  const qs = 230;
  const qx = W - 44 - qs;
  const qy = 470;
  drawQr(ctx, card.qr, qx, qy, qs);
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 2;
  ctx.strokeRect(qx, qy, qs, qs);
  ctx.font = `700 20px ${family}`;
  ctx.fillStyle = INK;
  ctx.fillText("Attendance", lx, qy + 40);
  ctx.font = `500 18px ${family}`;
  ctx.fillStyle = MUTED;
  wrap(ctx, "Show this QR code at the school counter to mark your attendance.", qx - lx - 24, 4).forEach((l, i) => ctx.fillText(l, lx, qy + 74 + i * 26));
  const issued = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date());
  ctx.font = `600 17px ${family}`;
  ctx.fillStyle = BODY;
  ctx.fillText(`Issued: ${issued}`, lx, qy + qs - 6);

  // Principal's signature.
  const sigY = 800;
  ctx.fillStyle = INK;
  ctx.fillRect(W - 44 - 280, sigY, 280, 1.5);
  ctx.textAlign = "center";
  ctx.font = `600 18px ${family}`;
  ctx.fillStyle = BODY;
  ctx.fillText("Principal's Signature", W - 44 - 140, sigY + 30);
  ctx.textAlign = "left";

  // Instructions.
  ctx.font = `500 16px ${family}`;
  const note = wrap(ctx, `Note: ${BACK_NOTE}`, W - 88, 3);
  ctx.fillStyle = "#475569";
  note.forEach((l, i) => ctx.fillText(l, lx, 878 + i * 23));

  // Bottom band.
  ctx.fillStyle = BLUE;
  ctx.fillRect(0, H - 52, W, 8);
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, H - 44, W, 44);
  cardBorder(ctx);
}
