"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";

/** Minimal typing for the browser's built-in QR detector (Chrome, Edge, Android). */
type Detector = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };
type JsQr = (d: Uint8ClampedArray, w: number, h: number, o?: { inversionAttempts: "dontInvert" }) => { data: string } | null;

/**
 * Webcam QR reader. Calls `onCode` with each decoded text (the same code is
 * reported at most once every 4 seconds, so holding a card still marks it
 * once). Uses the browser's BarcodeDetector when available, jsQR otherwise.
 */
export function QrCamera({ onCode }: { onCode: (text: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const last = useRef<{ text: string; at: number } | null>(null);
  const onCodeRef = useRef(onCode);
  const [state, setState] = useState<"off" | "starting" | "on">("off");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onCodeRef.current = onCode;
  }, [onCode]);

  function stopStream() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }

  async function start() {
    setError(null);
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError("The camera needs a secure (https://) address. A handheld scanner still works.");
      return;
    }
    setState("starting");
    try {
      stopStream();
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "user" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setState("on");
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      setError(name === "NotAllowedError" ? "Camera permission was refused. Allow it in the browser settings." : name === "NotFoundError" ? "No camera found." : "The camera could not be started.");
      setState("off");
    }
  }

  useEffect(() => stopStream, []);

  useEffect(() => {
    if (state !== "on") return;
    let stopped = false;
    let raf = 0;
    let lastTick = 0;
    let busy = false;
    const W = window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector };
    const detector = W.BarcodeDetector ? new W.BarcodeDetector({ formats: ["qr_code"] }) : null;
    let jsqr: JsQr | null = null;
    if (!detector) import("jsqr").then((m) => (jsqr = m.default as unknown as JsQr));
    const tick = async (t: number) => {
      if (stopped) return;
      raf = requestAnimationFrame(tick);
      if (busy || t - lastTick < 120) return;
      lastTick = t;
      const v = videoRef.current;
      if (!v || v.readyState < 2 || !v.videoWidth) return;
      busy = true;
      try {
        let text: string | undefined;
        if (detector) text = (await detector.detect(v))[0]?.rawValue;
        else if (jsqr) {
          const c = canvasRef.current!;
          const scale = Math.min(1, 640 / v.videoWidth);
          c.width = Math.round(v.videoWidth * scale);
          c.height = Math.round(v.videoHeight * scale);
          const ctx = c.getContext("2d", { willReadFrequently: true })!;
          ctx.drawImage(v, 0, 0, c.width, c.height);
          const img = ctx.getImageData(0, 0, c.width, c.height);
          text = jsqr(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data;
        }
        const now = Date.now();
        if (text && !(last.current && last.current.text === text && now - last.current.at < 4000)) {
          last.current = { text, at: now };
          onCodeRef.current(text);
        }
      } catch {
        /* an unreadable frame is skipped */
      } finally {
        busy = false;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
    };
  }, [state]);

  return (
    <div className="space-y-2">
      <div className={`relative aspect-video overflow-hidden rounded-md border border-zinc-200 bg-zinc-950 ${state === "off" ? "hidden" : ""}`}>
        <video ref={videoRef} muted playsInline className="h-full w-full object-cover" />
        <canvas ref={canvasRef} className="hidden" />
        {state === "starting" && <p className="absolute inset-0 flex items-center justify-center text-sm text-zinc-300">Starting camera…</p>}
      </div>
      <Button
        type="button"
        variant="secondary"
        className="w-full"
        onClick={() => {
          if (state === "off") start();
          else {
            stopStream();
            setState("off");
          }
        }}
      >
        {state === "off" ? "Use webcam" : "Stop webcam"}
      </Button>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
