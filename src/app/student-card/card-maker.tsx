"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { lookupCard, type CardLookupState } from "./actions";
import { drawCard, H, SCALE, W } from "./draw-card";

/*
 * Self-service student ID card. The text and the attendance QR code come
 * from the school's records (read-only). The photo is chosen on this
 * device and drawn into the card here in the browser: it is NEVER uploaded
 * or saved anywhere. Printing gives exactly one card-sized page
 * (85.6 x 54 mm); "Save as PDF" makes a card-sized PDF.
 */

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
  const [png, setPng] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<string | null>(null);
  const cards = state?.cards ?? [];
  const card = cards[Math.min(picked, cards.length - 1)] ?? null;

  // Draw the card whenever the data or the photo changes (after the page font has loaded).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !card) return;
    let cancelled = false;
    document.fonts.ready.then(() => {
      if (cancelled) return;
      drawCard(canvas, card, photo, getComputedStyle(document.body).fontFamily || "sans-serif");
      setPng(canvas.toDataURL("image/png"));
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

  function removePhoto() {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setPhoto(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  return (
    <>
      <style>{"@page { size: 85.6mm 54mm; margin: 0; } @media print { html, body { margin: 0 !important; padding: 0 !important; background: #fff; } }"}</style>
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
                    ["Class", card.className ?? "—"],
                    ["Roll No.", card.rollNo ?? "—"],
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
              <canvas ref={canvasRef} width={W * SCALE} height={H * SCALE} className="mx-auto block h-auto w-full max-w-[640px]" aria-label="Your student ID card" />
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <button type="button" onClick={() => window.print()} disabled={!png} className={`${buttonClass} bg-zinc-900 text-white hover:bg-zinc-800`}>
                  Print card
                </button>
                {png && (
                  <a href={png} download="student-card.png" className={`${buttonClass} bg-white text-zinc-800 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50`}>
                    Download image
                  </a>
                )}
              </div>
              <p className="mt-3 text-center text-xs text-zinc-500">
                Prints at real ID-card size (85.6 × 54 mm). To get a PDF, choose &quot;Save as PDF&quot; as the printer. On a normal printer, keep the scale at 100%.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* What the printer gets: only the card, at real card size. */}
      {png && (
        <div className="hidden print:block">
          {/* eslint-disable-next-line @next/next/no-img-element -- a local, generated image */}
          <img src={png} alt="Student ID card" style={{ display: "block", width: "85.6mm", height: "54mm" }} />
        </div>
      )}
    </>
  );
}
