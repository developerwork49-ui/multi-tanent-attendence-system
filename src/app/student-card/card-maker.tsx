"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { lookupCard, type CardLookupState } from "./actions";
import { drawBack, drawFront, H, SCALE, W } from "./draw-card";

/*
 * Self-service student ID card. The text and the attendance QR code come
 * from the school's records (read-only). The photo is chosen on this
 * device and drawn into the card here in the browser: it is NEVER uploaded
 * or saved anywhere. The card is portrait and double-sided. Printing gives
 * either two card-sized pages (front, then back; 54 x 85.6 mm, full-bleed
 * for a card printer or a PDF) or both sides on one A4 sheet at true size
 * with rounded cut lines, to cut out. Both print layouts use zero page
 * margins, so the browser cannot add its date / address header on top.
 */

/** CR80 card corner radius (on screen and on the A4 cut-out). */
const CORNER = "3.18mm";

const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

function formatCnicInput(raw: string): string {
  const d = raw.replace(/\D/g, "").slice(0, 13);
  if (d.length <= 5) return d;
  if (d.length <= 12) return `${d.slice(0, 5)}-${d.slice(5)}`;
  return `${d.slice(0, 5)}-${d.slice(5, 12)}-${d.slice(12)}`;
}

const inputClass =
  "block w-full rounded-md border-0 bg-white px-3 py-2 text-sm text-zinc-950 shadow-xs ring-1 ring-inset ring-zinc-300 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-zinc-900";
const buttonClass = "inline-flex h-10 items-center justify-center rounded-md px-4 text-sm font-medium transition-colors disabled:opacity-50";

export function CardMaker() {
  const [state, action, pending] = useActionState<CardLookupState, FormData>(lookupCard, undefined);
  const [cnic, setCnic] = useState("");
  const [picked, setPicked] = useState(0);
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [front, setFront] = useState<string | null>(null);
  const [back, setBack] = useState<string | null>(null);
  const [printMode, setPrintMode] = useState<"card" | "sheet">("card");
  const frontRef = useRef<HTMLCanvasElement>(null);
  const backRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<string | null>(null);
  const cards = state?.cards ?? [];
  const card = cards[Math.min(picked, cards.length - 1)] ?? null;

  // Draw both sides whenever the data or the photo changes (after the page font has loaded).
  useEffect(() => {
    const f = frontRef.current;
    const b = backRef.current;
    if (!f || !b || !card) return;
    let cancelled = false;
    document.fonts.ready.then(() => {
      if (cancelled) return;
      const family = getComputedStyle(document.body).fontFamily || "sans-serif";
      drawFront(f, card, photo, family);
      drawBack(b, card, family);
      setFront(f.toDataURL("image/png"));
      setBack(b.toDataURL("image/png"));
    });
    return () => {
      cancelled = true;
    };
  }, [card, photo]);

  // Free the photo from memory when leaving.
  useEffect(() => () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
  }, []);

  function choosePhoto(file: File | undefined) {
    setPhotoError(null);
    if (!file) return;
    if (!file.type.startsWith("image/")) return setPhotoError("Choose a photo (JPG or PNG).");
    if (file.size > MAX_PHOTO_BYTES) return setPhotoError("This photo is too large (max 15 MB).");
    // Read locally only: an object URL never leaves this browser.
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      setPhoto(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setPhotoError("This photo could not be opened. Try another one.");
    };
    img.src = url;
  }

  /** Prints both sides: as two card-sized pages, or together on one A4 sheet. */
  function print(mode: "card" | "sheet") {
    flushSync(() => setPrintMode(mode));
    window.print();
  }

  function removePhoto() {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setPhoto(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  return (
    <>
      <style>
        {`@page { size: ${printMode === "card" ? "54mm 85.6mm" : "A4 portrait"}; margin: 0; }
        @media print {
          html, body, main { display: block !important; margin: 0 !important; padding: 0 !important; background: #fff !important; min-height: 0 !important; height: auto !important; }
          .card-page { width: 54mm; height: 85.6mm; overflow: hidden; break-after: page; break-inside: avoid; }
          .card-page:last-child { break-after: auto; }
          .card-page img, .card-sheet img { display: block; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }`}
      </style>
      <div className="mx-auto w-full max-w-3xl px-4 py-10 print:hidden sm:py-14">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">Make your student ID card</h1>
        <p className="mt-1 text-sm text-zinc-600">Enter your CNIC / B-Form number and date of birth. Your details come from your school&apos;s records.</p>

        <form action={action} className="mt-6 rounded-lg border border-zinc-200 bg-white p-5" onSubmit={() => setPicked(0)}>
          <div className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <div>
              <label htmlFor="cnic" className="block text-sm font-medium text-zinc-900">
                CNIC / B-Form No.
              </label>
              <input
                id="cnic"
                name="cnic"
                inputMode="numeric"
                autoComplete="off"
                placeholder="12345-1234567-1"
                value={cnic}
                onChange={(e) => setCnic(formatCnicInput(e.target.value))}
                className={`${inputClass} mt-1.5 tabular-nums`}
                required
              />
            </div>
            <div>
              <label htmlFor="dob" className="block text-sm font-medium text-zinc-900">
                Date of birth
              </label>
              <input id="dob" name="dob" type="date" className={`${inputClass} mt-1.5`} required />
            </div>
            <button type="submit" disabled={pending} className={`${buttonClass} bg-zinc-900 text-white hover:bg-zinc-800`}>
              {pending ? "Checking…" : "Find my details"}
            </button>
          </div>
          {state?.error && (
            <p className="mt-3 text-sm text-red-600" role="alert">
              {state.error}
            </p>
          )}
        </form>

        {card && (
          <div className="mt-6 space-y-6">
            {cards.length > 1 && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-zinc-600">Choose your school:</span>
                {cards.map((c, i) => (
                  <button
                    key={`${c.schoolName}-${i}`}
                    type="button"
                    onClick={() => setPicked(i)}
                    className={`${buttonClass} h-8 ring-1 ring-inset ${i === picked ? "bg-zinc-900 text-white ring-zinc-900" : "bg-white text-zinc-700 ring-zinc-300 hover:bg-zinc-50"}`}
                  >
                    {c.schoolName}
                  </button>
                ))}
              </div>
            )}

            <div className="grid gap-6 rounded-lg border border-zinc-200 bg-white p-5 sm:grid-cols-2">
              <dl className="space-y-3 text-sm">
                {(
                  [
                    ["Name", card.fullName],
                    ["Father name", card.guardianName ?? "—"],
                    ["CNIC / B-Form", card.cnic],
                    ["Class", card.className ?? "—"],
                    ["Roll No.", card.rollNo ?? "—"],
                    ["Phone No.", card.guardianPhone ?? "—"],
                    ["School", card.schoolName],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">{k}</dt>
                    <dd className="mt-0.5 font-medium text-zinc-950">{v}</dd>
                  </div>
                ))}
                <p className="text-xs text-zinc-500">Something wrong? Only your school office can change these details. The QR code on the card marks your attendance at the school counter: keep the card safe.</p>
              </dl>
              <div>
                <label htmlFor="photo" className="block text-sm font-medium text-zinc-900">
                  Your photo
                </label>
                <input
                  ref={fileRef}
                  id="photo"
                  type="file"
                  accept="image/*"
                  onChange={(e) => choosePhoto(e.target.files?.[0])}
                  className="mt-1.5 block w-full cursor-pointer text-sm text-zinc-600 file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-zinc-900 file:px-3 file:py-2 file:text-sm file:font-medium file:text-white"
                />
                {photo && (
                  <button type="button" onClick={removePhoto} className="mt-2 text-sm font-medium text-zinc-600 hover:text-zinc-950">
                    Remove photo
                  </button>
                )}
                {photoError && <p className="mt-2 text-sm text-red-600">{photoError}</p>}
                <p className="mt-2 text-xs text-zinc-500">Your photo stays on this device. It is never uploaded or saved.</p>
              </div>
            </div>

            <div className="rounded-lg border border-zinc-200 bg-white p-5">
              <div className="grid gap-6 sm:grid-cols-2">
                {(
                  [
                    ["Front", frontRef],
                    ["Back", backRef],
                  ] as const
                ).map(([side, ref]) => (
                  <figure key={side} className="text-center">
                    <canvas
                      ref={ref}
                      width={W * SCALE}
                      height={H * SCALE}
                      className="mx-auto block h-auto w-full max-w-[300px] rounded-[18px] shadow-sm ring-1 ring-zinc-200"
                      aria-label={`Student ID card, ${side.toLowerCase()}`}
                    />
                    <figcaption className="mt-2 text-xs font-medium uppercase tracking-wide text-zinc-500">{side}</figcaption>
                  </figure>
                ))}
              </div>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                <button type="button" onClick={() => print("card")} disabled={!front || !back} className={`${buttonClass} bg-zinc-900 text-white hover:bg-zinc-800`}>
                  Print card
                </button>
                <button type="button" onClick={() => print("sheet")} disabled={!front || !back} className={`${buttonClass} bg-white text-zinc-800 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50`}>
                  Print on A4 sheet
                </button>
                {front && (
                  <a href={front} download="student-card-front.png" className={`${buttonClass} bg-white text-zinc-800 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50`}>
                    Download front
                  </a>
                )}
                {back && (
                  <a href={back} download="student-card-back.png" className={`${buttonClass} bg-white text-zinc-800 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50`}>
                    Download back
                  </a>
                )}
              </div>
              <p className="mx-auto mt-3 max-w-lg text-center text-xs text-zinc-500">
                <strong className="font-medium text-zinc-700">Print card</strong>: two pages at real ID-card size (54 × 85.6 mm), front then back, for a card
                printer or a print shop; choose &quot;Save as PDF&quot; to get a PDF. <strong className="font-medium text-zinc-700">Print on A4 sheet</strong>: for a normal
                printer, both sides on one page at true size, to cut out and stick back to back. Keep the scale at 100% (&quot;Actual size&quot;).
              </p>
            </div>
          </div>
        )}
      </div>

      {/* What the printer gets: only the card sides, at real card size. */}
      {front && back && (
        <div className="hidden print:block">
          {printMode === "card" ? (
            [front, back].map((src, i) => (
              <div key={i} className="card-page">
                {/* eslint-disable-next-line @next/next/no-img-element -- a local, generated image */}
                <img src={src} alt={i === 0 ? "Student ID card, front" : "Student ID card, back"} style={{ width: "54mm", height: "85.6mm" }} />
              </div>
            ))
          ) : (
            <div className="card-sheet" style={{ padding: "15mm" }}>
              <div style={{ display: "flex", gap: "12mm" }}>
                {[front, back].map((src, i) => (
                  <figure key={i} style={{ margin: 0, breakInside: "avoid" }}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- a local, generated image */}
                    <img
                      src={src}
                      alt={i === 0 ? "Front" : "Back"}
                      style={{ width: "54mm", height: "85.6mm", borderRadius: CORNER, outline: "0.25mm dashed #9ca3af", outlineOffset: "0.8mm" }}
                    />
                    <figcaption style={{ marginTop: "3mm", font: "9pt sans-serif", color: "#6b7280" }}>{i === 0 ? "Front" : "Back"}</figcaption>
                  </figure>
                ))}
              </div>
              <p style={{ marginTop: "6mm", font: "9pt sans-serif", color: "#6b7280" }}>
                Printed at 100% scale, each side is exactly 54 × 85.6 mm. Cut along the dashed lines and stick the two sides back to back.
              </p>
            </div>
          )}
        </div>
      )}
    </>
  );
}
