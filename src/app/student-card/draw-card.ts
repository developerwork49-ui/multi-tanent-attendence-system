import QRCode from "qrcode";

/*
 * Draws the double-sided student ID card (portrait) on canvases, in the
 * browser. Pure drawing: no network, so the photo never leaves the device.
 *
 * Size: ID-1 / CR80 card upright, 54 x 85.6 mm. Drawn in 638 x 1012 units
 * (300 dpi) at 2x = 600 dpi, so text and the QR code print sharply.
 *
 * Print-ready: the image is FULL-BLEED (square corners, colours to the
 * edge, no hairline border), because card printers and cutters are never
 * exactly on the line: a border drawn at the edge would print unevenly and
 * rounded corners would leave white slivers. The rounded look on screen
 * and the cut line on the A4 sheet come from the page, not the image.
 * All text stays inside a safe area (>= 3.4 mm from every edge), and
 * every block is laid out from the text it actually holds, so long names,
 * classes or school names wrap instead of overlapping or being cut off.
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

/** Distance (units) between the card edge and any text: 40 units = 3.4 mm. */
const SAFE = 40;

const NAVY = "#1e3a8a";
const BLUE = "#2563eb";
const INK = "#0f172a";
const BODY = "#334155";
const MUTED = "#64748b";
const RULE = "#e2e8f0";

export const BACK_NOTE = "Please colour print of this ID Card. Attestation is mandatory. Bring CNIC and last qualification certificate.";

/* ---------------------------------------------------------------- helpers */

function setup(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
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

const font = (weight: number, size: number, family: string) => `${weight} ${size}px ${family}`;

/** Splits text into lines of `maxWidth` (current font); with `maxLines`, the last line is shortened with … if needed. */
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
  // A single word wider than the line (a very long code): cut it to fit.
  for (let i = 0; i < lines.length; i++) {
    while (lines[i].length > 1 && ctx.measureText(lines[i]).width > maxWidth) lines[i] = lines[i].slice(0, -1);
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = `${kept[maxLines - 1]} ${lines.slice(maxLines).join(" ")}`;
  while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last.trimEnd()}…`;
  return kept;
}

/**
 * The largest size (from `sizes`) at which the text fits in one line, or
 * else in at most `maxLines` lines without being shortened. Only at the
 * smallest size is the last line shortened with … (extreme input only).
 */
function fitLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  sizes: number[],
  maxLines: number,
  weight: number,
  family: string,
): { lines: string[]; size: number } {
  for (const size of sizes) {
    ctx.font = font(weight, size, family);
    if (ctx.measureText(text).width <= maxWidth) return { lines: [text], size };
  }
  for (const size of sizes) {
    ctx.font = font(weight, size, family);
    const lines = wrap(ctx, text, maxWidth, maxLines);
    if (!lines[lines.length - 1].endsWith("…")) return { lines, size };
  }
  const size = sizes[sizes.length - 1];
  ctx.font = font(weight, size, family);
  return { lines: wrap(ctx, text, maxWidth, maxLines), size };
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

/** Curved header: a blue accent edge under a navy band (to the card edges). */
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

/** Matching curved band at the bottom. Its highest point is about H - 120. */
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

type Line = { text: string; size: number; weight: number; color: string; label?: string };

/**
 * "Class:  Pre-Engineering" as centred line(s): the label stays on the
 * first line and a long value wraps onto a second line.
 */
function detailLines(ctx: CanvasRenderingContext2D, label: string, value: string, maxWidth: number, sizes: number[], family: string): Line[] {
  const room = (size: number) => {
    ctx.font = font(600, size - 2, family);
    const lw = ctx.measureText(`${label}  `).width;
    ctx.font = font(700, size, family);
    return maxWidth - lw;
  };
  const out = (lines: string[], size: number): Line[] => lines.map((text, j) => ({ text, size, weight: 700, color: BODY, ...(j === 0 && { label }) }));
  // One line if any size allows it, else two lines, shortened only as a last resort.
  for (const size of sizes) {
    const w = room(size);
    if (ctx.measureText(value).width <= w) return out([value], size);
  }
  for (const size of sizes) {
    const lines = wrap(ctx, value, room(size), 2);
    if (!lines[lines.length - 1].endsWith("…")) return out(lines, size);
  }
  const size = sizes[sizes.length - 1];
  return out(wrap(ctx, value, room(size), 2), size);
}

export function drawFront(canvas: HTMLCanvasElement, card: CardFace, photo: HTMLImageElement | null, family: string) {
  const ctx = setup(canvas);
  if (!ctx) return;
  topCurve(ctx);

  // School name (one or two lines) and the card title, on the navy band.
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  const school = fitLines(ctx, card.schoolName, W - 2 * SAFE, [36, 32, 28, 26, 24], 2, 700, family);
  ctx.font = font(700, school.size, family);
  const lineH = school.size * 1.18;
  const top = school.lines.length === 1 ? 84 : 66;
  school.lines.forEach((l, i) => ctx.fillText(l, W / 2, top + i * lineH));
  ctx.font = font(600, 18, family);
  ctx.fillStyle = "#bfdbfe";
  spaced(ctx, "STUDENT IDENTITY CARD", W / 2, top + (school.lines.length - 1) * lineH + 44, 3);

  // Large photo, centred (cover-cropped into a rounded frame).
  const pw = 296;
  const ph = 352;
  const px = (W - pw) / 2;
  const py = 262;
  ctx.save();
  roundRect(ctx, px, py, pw, ph, 22);
  ctx.clip();
  if (photo && photo.naturalWidth > 0 && photo.naturalHeight > 0) {
    const scale = Math.max(pw / photo.naturalWidth, ph / photo.naturalHeight);
    const sw = pw / scale;
    const sh = ph / scale;
    ctx.drawImage(photo, (photo.naturalWidth - sw) / 2, (photo.naturalHeight - sh) / 2, sw, sh, px, py, pw, ph);
  } else {
    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(px, py, pw, ph);
    ctx.font = font(600, 18, family);
    ctx.fillStyle = "#94a3b8";
    spaced(ctx, "PHOTO", W / 2, py + ph / 2 + 6, 3);
  }
  ctx.restore();
  roundRect(ctx, px - 6, py - 6, pw + 12, ph + 12, 26);
  ctx.lineWidth = 4;
  ctx.strokeStyle = NAVY;
  ctx.stroke();

  // Name, class and roll no.: laid out from their real size and centred in
  // the space between the photo and the bottom band (never touching it).
  const areaTop = py + ph + 6 + 28;
  const areaBottom = H - 136;
  const maxWidth = W - 2 * SAFE - 20;
  let lines: { line: Line; gap: number }[] = [];
  for (const shrink of [0, 4, 8]) {
    const name = fitLines(ctx, card.fullName, maxWidth, [40 - shrink, 36 - shrink, 32 - shrink, 28 - shrink], 2, 800, family);
    const detailSizes = [26 - shrink, 24 - shrink, 22 - shrink, 20 - shrink].filter((s) => s >= 16);
    const cls = detailLines(ctx, "Class:", card.className ?? "—", maxWidth, detailSizes, family);
    lines = [
      ...name.lines.map((text, i) => ({ line: { text, size: name.size, weight: 800, color: INK }, gap: i === 0 ? 0 : name.size * 0.2 })),
      ...cls.map((line, i) => ({ line, gap: i === 0 ? 20 : 6 })),
      ...detailLines(ctx, "Roll No:", card.rollNo ?? "—", maxWidth, detailSizes, family).map((line, i) => ({ line, gap: i === 0 ? (cls.length > 1 ? 16 : 10) : 6 })),
    ];
    if (lines.reduce((h, l) => h + l.gap + l.line.size, 0) <= areaBottom - areaTop) break;
  }
  const height = lines.reduce((h, l) => h + l.gap + l.line.size, 0);
  let y = areaTop + Math.max(0, (areaBottom - areaTop - height) / 2);
  for (const { line, gap } of lines) {
    y += gap + line.size;
    const baseline = y - line.size * 0.2;
    if (line.label) {
      ctx.font = font(600, line.size - 2, family);
      const label = `${line.label}  `;
      const lw = ctx.measureText(label).width;
      ctx.font = font(line.weight, line.size, family);
      const vw = ctx.measureText(line.text).width;
      const start = W / 2 - (lw + vw) / 2;
      ctx.textAlign = "left";
      ctx.font = font(600, line.size - 2, family);
      ctx.fillStyle = MUTED;
      ctx.fillText(label, start, baseline);
      ctx.font = font(line.weight, line.size, family);
      ctx.fillStyle = line.color;
      ctx.fillText(line.text, start + lw, baseline);
      ctx.textAlign = "center";
    } else {
      ctx.font = font(line.weight, line.size, family);
      ctx.fillStyle = line.color;
      ctx.fillText(line.text, W / 2, baseline);
    }
  }

  bottomCurve(ctx);
  ctx.textAlign = "left";
}

/* ---------------------------------------------------------------- back */

export function drawBack(canvas: HTMLCanvasElement, card: CardFace, family: string) {
  const ctx = setup(canvas);
  if (!ctx) return;

  // Simple header: the school name on a navy band.
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, W, 112);
  ctx.fillStyle = BLUE;
  ctx.fillRect(0, 112, W, 8);
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  const school = fitLines(ctx, card.schoolName, W - 2 * SAFE, [30, 27, 24, 22], 2, 700, family);
  ctx.font = font(700, school.size, family);
  const lh = school.size * 1.15;
  const sy = school.lines.length === 1 ? 70 : 52;
  school.lines.forEach((l, i) => ctx.fillText(l, W / 2, sy + i * lh));
  ctx.textAlign = "left";

  // Details list: long values wrap onto a second line instead of being cut.
  const rows: [string, string][] = [
    ["Name", card.fullName],
    ["Father Name", card.guardianName ?? "—"],
    ["CNIC", card.cnic],
    ["Course/Class", card.className ?? "—"],
    ["Phone No.", card.guardianPhone ?? "—"],
  ];
  const lx = SAFE + 4;
  const vx = 232;
  const valueWidth = W - lx - vx;
  const laid = rows.map(([k, v]) => ({ k, ...fitLines(ctx, v, valueWidth, [23, 21, 19], 2, 500, family) }));
  // Very long text everywhere: tighten the rows so the QR code keeps its size.
  const extra = laid.reduce((n, r) => n + r.lines.length - 1, 0);
  const rowGap = extra > 2 ? 50 : 56;
  let y = 182;
  for (const r of laid) {
    ctx.font = font(700, 22, family);
    ctx.fillStyle = INK;
    ctx.fillText(`${r.k}:`, lx, y);
    ctx.font = font(500, r.size, family);
    ctx.fillStyle = BODY;
    r.lines.forEach((l, i) => ctx.fillText(l, vx, y + i * (r.size + 5)));
    const last = y + (r.lines.length - 1) * (r.size + 5);
    ctx.fillStyle = RULE;
    ctx.fillRect(lx, last + 16, W - 2 * lx, 1.5);
    y = last + rowGap;
  }

  // Instructions at the bottom (above the band), measured first so the
  // QR code and the signature can use the space in between.
  ctx.font = font(500, 16, family);
  const note = wrap(ctx, `Note: ${BACK_NOTE}`, W - 2 * lx, 3);
  const noteTop = H - 60 - 18 - (note.length - 1) * 22;

  // QR code (right) with a short explanation on the left, below the
  // details. It only shrinks if long details took the room (never below a
  // reliably scannable size). The signature sits between it and the note.
  const qy = Math.max(470, y - rowGap + 16 + 40);
  const qs = Math.max(176, Math.min(230, noteTop - 16 - 90 - qy));
  const sigY = Math.round(Math.max(qy + qs + 44, (qy + qs + noteTop - 16) / 2 - 8));
  const qx = W - lx - qs;
  drawQr(ctx, card.qr, qx, qy, qs);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 2;
  ctx.strokeRect(qx, qy, qs, qs);
  ctx.font = font(700, 20, family);
  ctx.fillStyle = INK;
  ctx.fillText("Attendance", lx, qy + 36);
  ctx.font = font(500, 18, family);
  ctx.fillStyle = MUTED;
  wrap(ctx, "Show this QR code at the school counter to mark your attendance.", qx - lx - 24, 4).forEach((l, i) => ctx.fillText(l, lx, qy + 68 + i * 25));
  const issued = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date());
  ctx.font = font(600, 17, family);
  ctx.fillStyle = BODY;
  ctx.fillText(`Issued: ${issued}`, lx, qy + qs - 6);

  // Principal's signature.
  ctx.fillStyle = INK;
  ctx.fillRect(W - lx - 280, sigY, 280, 1.5);
  ctx.textAlign = "center";
  ctx.font = font(600, 18, family);
  ctx.fillStyle = BODY;
  ctx.fillText("Principal's Signature", W - lx - 140, sigY + 28);
  ctx.textAlign = "left";

  // Instructions.
  ctx.font = font(500, 16, family);
  ctx.fillStyle = "#475569";
  note.forEach((l, i) => ctx.fillText(l, lx, noteTop + i * 22));

  // Bottom band, to the card edges.
  ctx.fillStyle = BLUE;
  ctx.fillRect(0, H - 52, W, 8);
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, H - 44, W, 44);
}
