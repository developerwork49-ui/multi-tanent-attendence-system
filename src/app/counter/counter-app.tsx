"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addDays, daysOfMonth, dtf, monthLabel, shiftMonth, timeInZone, todayInZone, weekday } from "@/lib/dates";
import { WINDOW_CLOSED_MESSAGE, windowState, type Schedule, type WindowState } from "@/lib/attendance-window";
import { COUNTER_EDIT_DAYS, type ScanResult, type ScannedStudent } from "@/lib/scan-types";
import { tokenFromScan } from "@/lib/qr-format";
import {
  deviceId,
  deviceName,
  forgetSchoolData,
  isPersistent,
  kvGet,
  kvSet,
  queueAdd,
  queueAll,
  queueDelete,
  resetDeviceId,
  uuid,
  type QueuedEvent,
} from "@/lib/counter-store";
import { QrCamera } from "@/components/qr-camera";
import { LogoMark } from "@/components/icons";
import { Button, checkClass, inputBase } from "@/components/ui";
import { logout } from "@/lib/auth/actions";

/* ---------------------------------------------------------------------
 *  Types and data loading
 *
 *  Offline first: every arrival is saved on this computer (IndexedDB)
 *  and shown at once, then sent to the server, which has the final say.
 *  Without internet the counter keeps working from the saved student
 *  list; the queue is sent automatically when the connection is back.
 * ------------------------------------------------------------------- */

type Student = { id: number; name: string; gr: string; roll: string | null; classId: number | null; active: boolean; photo: string | null; token: string };
type RawBoot = {
  operator: { id: number; name: string };
  school: { id: number; name: string; timezone: string };
  schedule: Schedule;
  classes: { id: number; name: string }[];
  students: unknown[][];
  today: string;
  /** Why attendance can't be taken (subscription not active), or null. */
  attendanceBlocked?: string | null;
};
type Boot = Omit<RawBoot, "students"> & { students: Student[]; byId: Map<number, Student>; byToken: Map<string, Student> };
type Mark = "P" | "A";
type Cell = { m: Mark; t: string; pending?: boolean; auto?: boolean };
/** studentId -> day of month -> mark */
type Marks = Map<number, Map<number, Cell>>;
/** One arrival shown in "This session". result null = still checking with the server. */
type Recent = { key: string; at: string; result: ScanResult | null; pending: boolean };
type SyncReply = { ok: true; results: ({ id: string; date: string; result: ScanResult } | { id: string; error: string })[]; serverTime?: string };

const WEEKDAY = ["S", "M", "T", "W", "T", "F", "S"];
const HEARTBEAT_MS = 20_000;
/** Register rows per page: keeps the grid fast on slow counter computers. */
const PAGE_SIZE = 50;
const ROSTER_REFRESH_MS = 5 * 60_000;

class SignedOut extends Error {}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 401) throw new SignedOut();
  let data: (T & { ok?: boolean; error?: string }) | null = null;
  try {
    data = (await res.json()) as T & { ok?: boolean; error?: string };
  } catch {
    data = null;
  }
  if (!res.ok || !data) throw Object.assign(new Error(data?.error ?? "The server is not responding properly. Scans stay saved and are sent later."), { status: res.status });
  return data;
}

function parseBoot(d: RawBoot): Boot {
  const students = d.students.map((r) => ({
    id: r[0] as number,
    name: r[1] as string,
    gr: r[2] as string,
    roll: r[3] as string | null,
    classId: r[4] as number | null,
    active: r[5] as boolean,
    photo: r[6] as string | null,
    token: r[7] as string,
  }));
  return { ...d, students, byId: new Map(students.map((s) => [s.id, s])), byToken: new Map(students.map((s) => [s.token, s])) };
}

const hhmm = (d: Date, tz: string) => timeInZone(d, tz);
const hhmmss = (d: Date, tz: string) => timeInZone(d, tz, true);

/*
 * The attendance window follows the SERVER's clock, not this computer's:
 * every sync reply tells us the server time, and the difference is applied
 * to the window check and the clock shown here. (Scans still carry this
 * computer's own time; the server corrects it the same way.)
 */
let skewMs = 0;
const serverNow = () => new Date(Date.now() + skewMs);
function learnServerTime(serverTime: string | undefined, sentAt: number, receivedAt: number) {
  const server = serverTime ? new Date(serverTime).getTime() : NaN;
  if (!Number.isFinite(server)) return;
  const skew = server - (sentAt + receivedAt) / 2;
  // A few seconds is just network delay.
  skewMs = Math.abs(skew) > 5_000 ? skew : 0;
}
const BAD: ScanResult["kind"][] = ["unknown", "inactive", "invalid", "expired", "conflict", "suspended"];

let audio: AudioContext | null = null;
function beep(kind: ScanResult["kind"]) {
  try {
    audio ??= new AudioContext();
    const tones = kind === "ok" ? [[880, 0.12]] : kind === "duplicate" ? [[520, 0.08], [520, 0.08]] : [[200, 0.35]];
    let t = audio.currentTime;
    for (const [freq, len] of tones) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = freq;
      gain.gain.value = 0.15;
      osc.connect(gain).connect(audio.destination);
      osc.start(t);
      osc.stop(t + len);
      t += len + 0.06;
    }
  } catch {
    /* sound is optional */
  }
}

/** What the server will most likely answer, worked out on this computer (used at once, and offline). */
function evaluateLocally(boot: Boot, input: { type: "scan"; code: string } | { type: "arrive"; studentId: number }, now: Date, markToday: (id: number) => Cell | undefined): ScanResult {
  const tz = boot.school.timezone;
  const w = windowState(boot.schedule, tz, now);
  if (w.kind === "before") return { kind: "early", message: `Attendance opens at ${w.opensAt}.` };
  if (w.kind === "closed") return { kind: "closed", message: WINDOW_CLOSED_MESSAGE };
  if (w.kind === "dayoff") return { kind: "dayoff", message: "Today is not a school day in your attendance settings." };
  let s: Student | undefined;
  if (input.type === "scan") {
    const token = tokenFromScan(input.code);
    if (!token) return { kind: "invalid" };
    s = boot.byToken.get(token);
  } else s = boot.byId.get(input.studentId);
  if (!s) return { kind: "unknown" };
  const student: ScannedStudent = { id: s.id, fullName: s.name, studentCode: s.gr, photoKey: s.photo, className: s.classId ? (boot.classes.find((c) => c.id === s.classId)?.name ?? null) : null };
  if (!s.active) return { kind: "inactive", student };
  const existing = markToday(s.id);
  if (existing?.m === "P") return { kind: "duplicate", student, time: existing.t };
  return { kind: "ok", student, time: hhmm(now, tz) };
}

/* ---------------------------------------------------------------------
 *  The app
 * ------------------------------------------------------------------- */

export function CounterApp() {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [rosterSavedAt, setRosterSavedAt] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Subscription not active: attendance is paused (from the server). */
  const [blocked, setBlocked] = useState<string | null>(null);
  const blockedRef = useRef<string | null>(null);
  const [month, setMonth] = useState<string>("");
  const [marks, setMarks] = useState<Marks>(new Map());
  const [classId, setClassId] = useState<string>("all");
  const [fName, setFName] = useState("");
  const [fGr, setFGr] = useState("");
  const [fRoll, setFRoll] = useState("");
  const [page, setPage] = useState(1);
  // The side panel remembers whether it was hidden (per computer). It only
  // shows after the student list has loaded, so the server markup never differs.
  const [panelOpen, setPanelOpen] = useState(() => {
    try {
      return typeof window === "undefined" || localStorage.getItem("counter.panel") !== "closed";
    } catch {
      return true;
    }
  });
  const [edit, setEdit] = useState(false);
  const [now, setNow] = useState(() => serverNow());
  const [recent, setRecent] = useState<Recent[]>([]);
  const [query, setQuery] = useState("");
  const [online, setOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);
  const bootRef = useRef<Boot | null>(null);
  const monthRef = useRef("");
  const onlineRef = useRef(true);
  const marksRef = useRef<Marks>(new Map());
  const recentRef = useRef<Recent[]>([]);
  const flushing = useRef(false);
  const flushAgain = useRef(false);

  useEffect(() => {
    bootRef.current = boot;
    monthRef.current = month;
    onlineRef.current = online;
    marksRef.current = marks;
    recentRef.current = recent;
  }, [boot, month, online, marks, recent]);

  const tz = boot?.school.timezone ?? "UTC";
  const today = boot ? todayInZone(tz, now) : "";

  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOut) setSignedOut(true);
    else if (e instanceof TypeError) setOnline(false);
    else if ((e as { status?: number }).status === 402 && e instanceof Error) {
      blockedRef.current = e.message;
      setBlocked(e.message);
    } else setNotice(e instanceof Error ? e.message : "Something went wrong.");
  }, []);

  /** This school's waiting arrivals, oldest first. */
  const myQueue = useCallback(async () => {
    const b = bootRef.current;
    if (!b) return [];
    return (await queueAll()).filter((e) => e.schoolId === b.school.id).sort((x, y) => x.at.localeCompare(y.at));
  }, []);

  /** Loads a month of the register (saved copy when offline) and overlays arrivals still waiting to sync. */
  const loadMarks = useCallback(
    async (m: string) => {
      const b = bootRef.current;
      if (!b || !m) return;
      const key = `marks:${b.school.id}:${m}`;
      let rows: [number, number, Mark, string, number?][] | undefined;
      try {
        rows = (await api<{ marks: [number, number, Mark, string, number?][] }>(`/api/counter/marks?month=${m}`)).marks;
        kvSet(key, rows).catch(() => {});
        setOnline(true);
      } catch (e) {
        if (e instanceof SignedOut) return fail(e);
        setOnline(false);
        rows = await kvGet<[number, number, Mark, string, number?][]>(key).catch(() => undefined);
      }
      if (monthRef.current && monthRef.current !== m) return;
      const next: Marks = new Map();
      for (const [sid, day, mk, t, auto] of rows ?? []) {
        if (!next.has(sid)) next.set(sid, new Map());
        next.get(sid)!.set(day, { m: mk, t, auto: auto === 1 });
      }
      for (const e of await myQueue().catch(() => [] as QueuedEvent[])) {
        if (!e.local || e.local.date.slice(0, 7) !== m) continue;
        const day = Number(e.local.date.slice(8));
        if (!next.has(e.local.studentId)) next.set(e.local.studentId, new Map());
        const row = next.get(e.local.studentId)!;
        if (row.get(day)?.m !== "P") row.set(day, { m: "P", t: e.local.time, pending: true });
      }
      setMarks(next);
    },
    [fail, myQueue],
  );

  /** Puts a mark into the on-screen register right away. */
  const setLocalMark = useCallback((studentId: number, date: string, mark: Mark | null, time: string, pending = false) => {
    if (date.slice(0, 7) !== monthRef.current) return;
    const day = Number(date.slice(8));
    setMarks((prev) => {
      const next = new Map(prev);
      const row = new Map(next.get(studentId) ?? []);
      if (mark) row.set(day, { m: mark, t: time, pending });
      else row.delete(day);
      next.set(studentId, row);
      return next;
    });
  }, []);

  /**
   * Sends waiting arrivals to the server in batches (an empty batch is a
   * heartbeat). Safe to call any time: overlapping calls are merged.
   */
  const flush = useCallback(async (): Promise<void> => {
    if (!bootRef.current) return;
    if (flushing.current) {
      flushAgain.current = true;
      return;
    }
    flushing.current = true;
    let conflicts = 0;
    let changed = false;
    try {
      do {
        flushAgain.current = false;
        const all = await myQueue();
        const batch = all.slice(0, 50);
        let reply: SyncReply;
        const askedAt = Date.now();
        try {
          reply = await api<SyncReply>("/api/counter/sync", {
            deviceId: await deviceId(),
            deviceName: deviceName(),
            sentAt: new Date().toISOString(),
            remaining: all.length - batch.length,
            events: batch.map(({ id, type, code, studentId, at }) => ({ id, type, code, studentId, at })),
          });
        } catch (e) {
          // This browser's device id belongs to another school: start a new one.
          const status = (e as { status?: number }).status;
          if (status === 409 && conflicts++ < 2) {
            await resetDeviceId();
            flushAgain.current = true;
            continue;
          }
          // Subscription not active: the server refused the batch; the scans stay saved here.
          if (status === 402) {
            blockedRef.current = e instanceof Error ? e.message : "Attendance is paused.";
            setBlocked(blockedRef.current);
            break;
          }
          // A damaged item must never block the queue: drop it and keep the rest.
          if (status === 400 && batch.length) {
            await queueDelete([batch[0].id]);
            setNotice("One saved scan was damaged and could not be sent. Please scan that student again.");
            flushAgain.current = true;
            continue;
          }
          throw e;
        }
        learnServerTime(reply.serverTime, askedAt, Date.now());
        if (blockedRef.current) {
          blockedRef.current = null;
          setBlocked(null);
        }
        const done = reply.results.filter((r): r is { id: string; date: string; result: ScanResult } => "result" in r);
        await queueDelete(done.map((r) => r.id));
        setPendingCount(all.length - done.length);
        setOnline(true);
        setLastSync(new Date());
        if (done.length) {
          changed = true;
          const byId = new Map(done.map((r) => [r.id, r]));
          // Tell the operator when the server's answer for the latest scan needs attention.
          const top = recentRef.current[0];
          const answer = top && byId.get(top.key);
          if (answer && (top.result === null || (top.result.kind !== answer.result.kind && BAD.includes(answer.result.kind)))) beep(answer.result.kind);
          setRecent((list) => list.map((entry) => (byId.has(entry.key) ? { ...entry, result: byId.get(entry.key)!.result, pending: false } : entry)));
        }
        if (all.length > batch.length && done.length > 0) flushAgain.current = true;
      } while (flushAgain.current);
      if (changed) await loadMarks(monthRef.current);
    } catch (e) {
      fail(e);
    } finally {
      flushing.current = false;
    }
  }, [fail, loadMarks, myQueue]);

  /** Loads the student list (saved copy when offline). */
  const loadRoster = useCallback(
    async (quiet: boolean) => {
      try {
        const d = await api<RawBoot>("/api/counter/bootstrap");
        kvSet("boot", { savedAt: new Date().toISOString(), raw: d }).catch(() => {});
        bootRef.current = parseBoot(d);
        setBoot(bootRef.current);
        blockedRef.current = d.attendanceBlocked ?? null;
        setBlocked(blockedRef.current);
        setRosterSavedAt(null);
        setOnline(true);
        return true;
      } catch (e) {
        if (e instanceof SignedOut) {
          fail(e);
          return false;
        }
        if (quiet) return false;
        const saved = await kvGet<{ savedAt: string; raw: RawBoot }>("boot").catch(() => undefined);
        if (!saved) {
          setLoadError("No connection, and no student list is saved on this computer yet. Connect to the internet once and open the counter again.");
          return false;
        }
        bootRef.current = parseBoot(saved.raw);
        setBoot(bootRef.current);
        setRosterSavedAt(saved.savedAt);
        setOnline(false);
        return true;
      }
    },
    [fail],
  );

  // First load: student list, this month's register, then send anything left from before.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!(await loadRoster(false)) || cancelled) return;
      const m = todayInZone(bootRef.current?.school.timezone ?? "UTC").slice(0, 7);
      setMonth(m);
      monthRef.current = m;
      setPendingCount((await myQueue().catch(() => [])).length);
      await loadMarks(m);
      await flush();
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on open
  }, []);

  // Clock; heartbeat (sync + other counters' marks); fresh student list now and then.
  useEffect(() => {
    // Logic (today, window) needs minute precision; the visible clock ticks on its own.
    const clock = setInterval(() => setNow(serverNow()), 15_000);
    return () => clearInterval(clock);
  }, []);
  useEffect(() => {
    if (!boot) return;
    const beat = setInterval(async () => {
      await flush();
      if (monthRef.current === todayInZone(bootRef.current!.school.timezone).slice(0, 7)) await loadMarks(monthRef.current);
    }, HEARTBEAT_MS);
    const roster = setInterval(() => loadRoster(true), ROSTER_REFRESH_MS);
    return () => {
      clearInterval(beat);
      clearInterval(roster);
    };
  }, [boot, flush, loadMarks, loadRoster]);
  useEffect(() => {
    const up = () => {
      setOnline(true);
      flush();
    };
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, [flush]);

  function togglePanel() {
    setPanelOpen((open) => {
      try {
        localStorage.setItem("counter.panel", open ? "closed" : "open");
      } catch {
        /* not remembered */
      }
      return !open;
    });
    setTimeout(() => scanRef.current?.focus(), 0);
  }

  // Back online after starting from the saved list: load the fresh list.
  useEffect(() => {
    if (online && rosterSavedAt) loadRoster(true);
  }, [online, rosterSavedAt, loadRoster]);

  // Let the counter open without internet next time (production only: dev files aren't versioned).
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator) || !window.isSecureContext) return;
    // After signing in, this page was reached by in-app navigation, so the
    // worker can't control it yet ("ready" would never resolve): hand the
    // activated worker the files this page already loaded instead.
    navigator.serviceWorker
      .register("/counter-sw.js", { scope: "/counter" })
      .then(
        (reg) =>
          reg.active ??
          new Promise<ServiceWorker | null>((resolve) => {
            const w = reg.installing ?? reg.waiting;
            if (!w) return resolve(null);
            w.addEventListener("statechange", () => w.state === "activated" && resolve(w));
          }),
      )
      .then((worker) => {
        const urls = [location.pathname, ...performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.includes("/_next/static/"))];
        worker?.postMessage({ type: "precache", urls });
      })
      .catch(() => {});
    // Load the webcam decoder once so the webcam also works offline in every browser.
    const t = setTimeout(() => import("jsqr").catch(() => {}), 5000);
    return () => clearTimeout(t);
  }, []);

  const className = useMemo(() => new Map((boot?.classes ?? []).map((c) => [c.id, c.name])), [boot]);
  const win: WindowState | null = boot ? windowState(boot.schedule, tz, now) : null;

  /** An arrival (card or search): saved on this computer first, shown at once, then sent. */
  const record = useCallback(
    async (input: { type: "scan"; code: string } | { type: "arrive"; studentId: number }) => {
      const b = bootRef.current;
      if (!b) return;
      if (blockedRef.current) {
        beep("suspended");
        setNotice(blockedRef.current);
        return;
      }
      // Sent with this computer's own time (the server corrects it); checked and shown in server time.
      const at = new Date();
      const atServer = serverNow();
      const tzone = b.school.timezone;
      const date = todayInZone(tzone, atServer);
      const day = Number(date.slice(8));
      const local = evaluateLocally(b, input, atServer, (id) => (date.slice(0, 7) === monthRef.current ? marksRef.current.get(id)?.get(day) : undefined));
      const key = uuid();
      const shown = hhmmss(atServer, tzone);
      if (local.kind === "invalid") {
        beep("invalid");
        setRecent((r) => [{ key, at: shown, result: local, pending: false }, ...r].slice(0, 25));
        return;
      }
      const event: QueuedEvent = {
        id: key,
        schoolId: b.school.id,
        ...input,
        at: at.toISOString(),
        local: local.kind === "ok" ? { studentId: local.student.id, date, time: local.time } : undefined,
      };
      try {
        await queueAdd(event);
      } catch {
        setNotice("This scan could not be saved on this computer. Scan again.");
        beep("invalid");
        return;
      }
      setPendingCount((c) => c + 1);
      // An unknown card may be a student added after the list was saved: ask the server first.
      const wait = local.kind === "unknown" && onlineRef.current;
      setRecent((r) => [{ key, at: shown, result: wait ? null : local, pending: true }, ...r].slice(0, 25));
      if (!wait) beep(local.kind);
      if (local.kind === "ok") setLocalMark(local.student.id, date, "P", local.time, true);
      flush();
    },
    [flush, setLocalMark],
  );

  const scan = useCallback((code: string) => record({ type: "scan", code }), [record]);

  /** A student without a card, found by search. */
  const arrive = useCallback(
    (studentId: number) => {
      setQuery("");
      record({ type: "arrive", studentId });
      scanRef.current?.focus();
    },
    [record],
  );

  /** Register correction (needs a connection): blank -> P -> A -> blank. */
  const cycle = useCallback(
    async (s: Student, date: string) => {
      const day = Number(date.slice(8));
      const before = marks.get(s.id)?.get(day) ?? null;
      const next: Mark | null = before === null ? "P" : before.m === "P" ? "A" : null;
      setLocalMark(s.id, date, next, "");
      try {
        await api("/api/counter/mark", { type: "set", studentId: s.id, date, status: next });
      } catch (e) {
        setLocalMark(s.id, date, before?.m ?? null, before?.t ?? "");
        fail(e);
        if (e instanceof TypeError) setNotice("Corrections need an internet connection. Scanning still works offline.");
      }
    },
    [marks, setLocalMark, fail],
  );

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!boot || q.length < 1 || q.toUpperCase().startsWith("ATT1:")) return [];
    return boot.students
      .filter((s) => s.gr.toLowerCase() === q || (s.roll && s.roll.toLowerCase() === q) || s.name.toLowerCase().includes(q) || s.gr.toLowerCase().startsWith(q))
      .slice(0, 8);
  }, [boot, query]);

  function onScanSubmit(e: React.FormEvent) {
    e.preventDefault();
    const text = query.trim();
    if (!text) return;
    if (/^ATT1:/i.test(text)) {
      setQuery("");
      scan(text);
      return;
    }
    // Typing a GR number and pressing Enter marks that student at once.
    const exact = boot?.students.filter((s) => s.gr.toLowerCase() === text.toLowerCase()) ?? [];
    if (exact.length === 1) arrive(exact[0].id);
  }

  /** Sign out: forget the student list on this computer, keep unsent scans. */
  async function signOut() {
    if (pendingCount > 0 && !window.confirm(`${pendingCount} scan(s) have not reached the server yet. They stay saved on this computer and are sent the next time a counter of this school signs in here. Sign out anyway?`)) return;
    await forgetSchoolData().catch(() => {});
    await logout();
  }

  const days = useMemo(() => (month ? daysOfMonth(month) : []), [month]);
  const rows = useMemo(() => {
    const n = fName.trim().toLowerCase();
    const g = fGr.trim().toLowerCase();
    const r = fRoll.trim().toLowerCase();
    return (boot?.students ?? [])
      .filter((s) => s.active)
      .filter((s) => classId === "all" || (classId === "none" ? s.classId === null : s.classId === Number(classId)))
      .filter((s) => (!n || s.name.toLowerCase().includes(n)) && (!g || s.gr.toLowerCase().includes(g)) && (!r || (s.roll ?? "").toLowerCase() === r))
      .sort((a, b) => (className.get(a.classId ?? 0) ?? "~").localeCompare(className.get(b.classId ?? 0) ?? "~") || (a.roll ?? "").localeCompare(b.roll ?? "", undefined, { numeric: true }) || a.name.localeCompare(b.name));
  }, [boot, classId, fName, fGr, fRoll, className]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const pageRows = useMemo(() => rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE), [rows, current]);
  const filtered = classId !== "all" || fName || fGr || fRoll;

  if (signedOut) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <div className="max-w-sm text-center">
          <p className="text-lg font-semibold text-zinc-950">You are signed out</p>
          <p className="mt-1 text-sm text-zinc-500">Sign in again with the counter login.</p>
          {pendingCount > 0 && <p className="mt-2 text-sm text-zinc-700">{pendingCount} scan(s) are saved on this computer and will be sent after you sign in.</p>}
          <a href="/login" className="mt-4 inline-flex h-9 items-center rounded-md bg-zinc-900 px-4 text-sm font-medium text-white">
            Sign in
          </a>
        </div>
      </div>
    );
  }
  if (!boot) {
    return <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-zinc-500">{loadError ?? "Loading the register…"}</div>;
  }

  const todayDay = month === today.slice(0, 7) ? Number(today.slice(8)) : null;
  const presentToday = todayDay ? [...marks.values()].filter((r) => r.get(todayDay)?.m === "P").length : 0;
  const activeCount = boot.students.filter((s) => s.active).length;
  const last = recent[0];
  const scanBox = (compact: boolean) => (
    <form onSubmit={onScanSubmit} className={compact ? "min-w-64 flex-1" : undefined}>
      <label htmlFor="scan" className={compact ? "sr-only" : "text-sm font-medium text-zinc-900"}>
        Scan card, or type GR No., roll no. or name
      </label>
      <input
        id="scan"
        ref={scanRef}
        autoFocus
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={compact ? "Scan card, or type GR No., roll no. or name…" : "Waiting for a scan…"}
        className={`${inputBase} block w-full ${compact ? "" : "mt-1.5 py-2.5 text-base"}`}
      />
    </form>
  );
  const matchList = matches.length > 0 && (
    <ul className="divide-y divide-zinc-100 overflow-hidden rounded-md border border-zinc-200 bg-white text-sm" aria-label="Matching students">
      {matches.map((s) => (
        <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-2">
          <span className="min-w-0">
            <span className="block truncate font-medium text-zinc-950">{s.name}</span>
            <span className="text-xs tabular-nums text-zinc-500">
              GR {s.gr}
              {s.roll && ` · Roll ${s.roll}`}
              {s.classId && ` · ${className.get(s.classId)}`}
              {!s.active && " · inactive"}
            </span>
          </span>
          <Button type="button" variant="secondary" className="h-8 shrink-0" onClick={() => arrive(s.id)}>
            Present
          </Button>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header */}
      <header className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-zinc-200 bg-white px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <LogoMark size={26} />
          <div className="leading-tight">
            <p className="text-sm font-semibold text-zinc-950">{boot.school.name}</p>
            <p className="text-xs text-zinc-500">Attendance counter</p>
          </div>
        </div>
        <WindowBadge win={win} />
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <SyncStatus online={online} pending={pendingCount} lastSync={lastSync} tz={tz} persistent={isPersistent()} />
          <Clock tz={tz} />
          <span className="text-zinc-500">{boot.operator.name}</span>
          <form action={signOut}>
            <button type="submit" className="text-sm font-medium text-zinc-600 hover:text-zinc-950">
              Sign out
            </button>
          </form>
        </div>
      </header>
      {blocked && (
        <div className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm font-medium text-red-800" role="alert">
          Attendance is paused. {blocked}
        </div>
      )}
      {(rosterSavedAt || notice) && (
        <div className="flex items-center justify-between gap-4 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900" role="status">
          <span>
            {rosterSavedAt && `Working offline with the student list saved ${dtf("en-GB", { day: "numeric", month: "short", timeZone: tz }).format(new Date(rosterSavedAt))}, ${hhmm(new Date(rosterSavedAt), tz)}. Scans are saved on this computer. `}
            {notice}
          </span>
          {notice && (
            <button type="button" onClick={() => setNotice(null)} className="shrink-0 font-medium hover:underline">
              Dismiss
            </button>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left: scanning and search (can be hidden for a full-width register) */}
        {panelOpen && (
        <aside className="flex w-full shrink-0 flex-col gap-4 border-b border-zinc-200 bg-zinc-50 p-4 lg:w-96 lg:border-b-0 lg:border-r">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-zinc-500">Present today</span>
            <span className="text-3xl font-semibold tabular-nums tracking-tight text-zinc-950">
              {presentToday}
              <span className="text-base font-normal text-zinc-400"> / {activeCount}</span>
            </span>
          </div>
          {scanBox(false)}
          {matchList}
          {last && <ResultCard entry={last} online={online} />}
          <QrCamera onCode={scan} />
          {recent.length > 0 && (
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-zinc-200 bg-white">
              <p className="border-b border-zinc-100 px-3 py-2 text-xs font-medium text-zinc-500">This session</p>
              <ul className="max-h-64 divide-y divide-zinc-100 overflow-y-auto text-sm">
                {recent.map((r) => (
                  <li key={r.key} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <span className="truncate text-zinc-900">{r.result && "student" in r.result ? r.result.student.fullName : r.result ? LABEL[r.result.kind] : "Checking card…"}</span>
                    <span className={`shrink-0 text-xs tabular-nums ${!r.result ? "text-zinc-500" : r.result.kind === "ok" ? "text-emerald-700" : r.result.kind === "duplicate" ? "text-zinc-500" : "text-red-600"}`}>
                      {r.result ? SHORT[r.result.kind] : "…"}
                      {r.pending && r.result && " (not sent)"} · {r.at}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
        )}

        {/* Right: the register */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!panelOpen && (
            <div className="flex flex-wrap items-start gap-3 border-b border-zinc-200 bg-zinc-50 px-4 py-2.5">
              {scanBox(true)}
              {last?.result && (
                <span className={`self-center text-sm font-medium ${last.result.kind === "ok" ? "text-emerald-700" : last.result.kind === "duplicate" ? "text-zinc-600" : "text-red-600"}`} aria-live="assertive">
                  {LABEL[last.result.kind]}
                  {"student" in last.result && `: ${last.result.student.fullName}`}
                  {"time" in last.result && ` · ${last.result.time}`}
                </span>
              )}
              <span className="ml-auto self-center text-sm text-zinc-500">
                Present today <span className="font-semibold tabular-nums text-zinc-950">{presentToday}</span> / {activeCount}
              </span>
              {matchList && <div className="w-full max-w-xl">{matchList}</div>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-2.5">
            <button type="button" onClick={togglePanel} className="h-9 rounded-md px-3 text-sm font-medium text-zinc-700 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50" aria-expanded={panelOpen}>
              {panelOpen ? "‹ Hide panel" : "Show panel ›"}
            </button>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  const m = shiftMonth(month, -1);
                  setMonth(m);
                  monthRef.current = m;
                  loadMarks(m);
                }}
                className="h-9 rounded-md px-2.5 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50"
                aria-label="Previous month"
              >
                ←
              </button>
              <span className="w-32 text-center text-sm font-medium text-zinc-950">{monthLabel(month)}</span>
              <button
                type="button"
                onClick={() => {
                  const m = shiftMonth(month, 1);
                  setMonth(m);
                  monthRef.current = m;
                  loadMarks(m);
                }}
                disabled={month >= today.slice(0, 7)}
                className="h-9 rounded-md px-2.5 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50 disabled:opacity-40"
                aria-label="Next month"
              >
                →
              </button>
            </div>
            <label className={`ml-auto flex items-center gap-2 text-sm ${online ? "text-zinc-700" : "text-zinc-400"}`} title={online ? `Corrections: the last ${COUNTER_EDIT_DAYS} days` : "Corrections need an internet connection"}>
              <input type="checkbox" checked={edit && online} disabled={!online} onChange={(e) => setEdit(e.target.checked)} className={checkClass} />
              Edit marks
            </label>
          </div>
          {/* Column filters */}
          <div className="flex flex-wrap items-end gap-3 border-b border-zinc-200 bg-zinc-50/60 px-4 py-2.5">
            <div>
              <label htmlFor="f-class" className="block text-xs font-medium text-zinc-500">
                Class
              </label>
              <select
                id="f-class"
                value={classId}
                onChange={(e) => {
                  setClassId(e.target.value);
                  setPage(1);
                }}
                className={`${inputBase} mt-1 w-auto`}
              >
                <option value="all">All classes</option>
                {boot.classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option value="none">No class</option>
              </select>
            </div>
            {(
              [
                ["f-name", "Name", fName, setFName, "w-56"],
                ["f-gr", "GR No.", fGr, setFGr, "w-32"],
                ["f-roll", "Roll No.", fRoll, setFRoll, "w-24"],
              ] as const
            ).map(([id, label, value, set, width]) => (
              <div key={id}>
                <label htmlFor={id} className="block text-xs font-medium text-zinc-500">
                  {label}
                </label>
                <input
                  id={id}
                  type="search"
                  autoComplete="off"
                  value={value}
                  onChange={(e) => {
                    set(e.target.value);
                    setPage(1);
                  }}
                  className={`${inputBase} mt-1 ${width}`}
                />
              </div>
            ))}
            {filtered && (
              <button
                type="button"
                onClick={() => {
                  setClassId("all");
                  setFName("");
                  setFGr("");
                  setFRoll("");
                  setPage(1);
                }}
                className="h-9 text-sm font-medium text-zinc-600 hover:text-zinc-950"
              >
                Clear filters
              </button>
            )}
            <span className="ml-auto self-center text-sm text-zinc-500">
              {rows.length.toLocaleString("en-US")} student{rows.length === 1 ? "" : "s"}
            </span>
          </div>

          <RegisterTable rows={pageRows} days={days} today={today} marks={marks} edit={edit && online} className={className} onCycle={cycle} />
          {rows.length > PAGE_SIZE && (
            <nav className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200 px-4 py-2 text-sm" aria-label="Register pages">
              <span className="text-zinc-500">
                Showing {((current - 1) * PAGE_SIZE + 1).toLocaleString("en-US")}–{Math.min(current * PAGE_SIZE, rows.length).toLocaleString("en-US")} of{" "}
                {rows.length.toLocaleString("en-US")}
              </span>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setPage(1)} disabled={current === 1} className="h-8 rounded-md px-2.5 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50 disabled:opacity-40" aria-label="First page">
                  «
                </button>
                <button type="button" onClick={() => setPage(current - 1)} disabled={current === 1} className="h-8 rounded-md px-2.5 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50 disabled:opacity-40">
                  ‹ Previous
                </button>
                <span className="tabular-nums text-zinc-700">
                  Page {current} of {pages}
                </span>
                <button type="button" onClick={() => setPage(current + 1)} disabled={current === pages} className="h-8 rounded-md px-2.5 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50 disabled:opacity-40">
                  Next ›
                </button>
                <button type="button" onClick={() => setPage(pages)} disabled={current === pages} className="h-8 rounded-md px-2.5 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50 disabled:opacity-40" aria-label="Last page">
                  »
                </button>
              </div>
            </nav>
          )}
        </section>
      </div>
    </div>
  );
}

/** The month grid. Memoized: it only re-renders when its data changes, not on every clock tick. */
const RegisterTable = memo(function RegisterTable({
  rows,
  days,
  today,
  marks,
  edit,
  className,
  onCycle,
}: {
  rows: Student[];
  days: string[];
  today: string;
  marks: Marks;
  edit: boolean;
  className: Map<number, string>;
  onCycle: (s: Student, date: string) => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="border-separate border-spacing-0 text-xs">
        <thead>
          <tr>
            <th scope="col" className="sticky left-0 top-0 z-30 min-w-48 border-b border-r border-zinc-200 bg-zinc-50 px-3 py-2 text-left font-medium text-zinc-500">
              Name
            </th>
            <th scope="col" className="sticky top-0 z-20 border-b border-r border-zinc-200 bg-zinc-50 px-2 py-2 text-left font-medium text-zinc-500">
              Class
            </th>
            <th scope="col" className="sticky top-0 z-20 border-b border-r border-zinc-200 bg-zinc-50 px-2 py-2 text-left font-medium text-zinc-500">
              GR No.
            </th>
            <th scope="col" className="sticky top-0 z-20 border-b border-r border-zinc-200 bg-zinc-50 px-2 py-2 text-left font-medium text-zinc-500">
              Roll
            </th>
            {days.map((d) => {
              const day = Number(d.slice(8));
              const isToday = d === today;
              const weekend = weekday(d) === 0 || weekday(d) === 6;
              return (
                <th
                  key={d}
                  scope="col"
                  className={`sticky top-0 z-20 min-w-8 border-b border-r border-zinc-200 px-0 py-1 text-center font-medium tabular-nums ${isToday ? "bg-zinc-900 text-white" : weekend ? "bg-sticky-weekend text-zinc-400" : "bg-zinc-50 text-zinc-600"}`}
                >
                  <div className={`text-[10px] font-normal ${isToday ? "text-zinc-300" : ""}`}>{WEEKDAY[weekday(d)]}</div>
                  {day}
                </th>
              );
            })}
            <th scope="col" className="sticky top-0 z-20 border-b border-zinc-200 bg-zinc-50 px-2 py-2 text-right font-medium text-zinc-500">
              P
            </th>
            <th scope="col" className="sticky top-0 z-20 border-b border-zinc-200 bg-zinc-50 px-2 py-2 text-right font-medium text-zinc-500">
              A
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const row = marks.get(s.id);
            let p = 0;
            let a = 0;
            row?.forEach((v) => (v.m === "P" ? p++ : a++));
            return (
              <tr key={s.id} className="group">
                <th scope="row" className="sticky left-0 z-10 border-b border-r border-zinc-200 bg-white px-3 py-1 text-left font-normal group-hover:bg-zinc-50">
                  <span className="block max-w-48 truncate text-[13px] font-medium text-zinc-950">{s.name}</span>
                </th>
                <td className="whitespace-nowrap border-b border-r border-zinc-100 px-2 text-zinc-600">{s.classId ? className.get(s.classId) : "—"}</td>
                <td className="whitespace-nowrap border-b border-r border-zinc-100 px-2 tabular-nums text-zinc-600">{s.gr}</td>
                <td className="whitespace-nowrap border-b border-r border-zinc-100 px-2 tabular-nums text-zinc-600">{s.roll ?? "—"}</td>
                {days.map((d) => {
                  const day = Number(d.slice(8));
                  const v = row?.get(day);
                  const locked = d > today || d < addDays(today, -COUNTER_EDIT_DAYS);
                  const weekend = weekday(d) === 0 || weekday(d) === 6;
                  const bg = v?.m === "A" ? "bg-red-50" : d === today ? "bg-zinc-50" : weekend ? "bg-sticky-weekend" : "";
                  const title = v ? `${v.m === "P" ? "Present" : v.auto ? "Absent (not scanned)" : "Absent"}${v.t && !v.auto ? ` · ${v.t}` : ""}${v.pending ? " · saved on this computer, not sent yet" : ""}` : undefined;
                  const content = v ? (
                    <span className={`text-[13px] font-semibold ${v.m === "P" ? (v.pending ? "text-emerald-500 underline decoration-dotted underline-offset-2" : "text-emerald-700") : "text-red-600"}`} title={title}>
                      {v.m}
                    </span>
                  ) : (
                    <span className="text-zinc-300">·</span>
                  );
                  return (
                    <td key={d} className={`h-9 border-b border-r border-zinc-100 p-0 text-center ${bg}`}>
                      {edit && !locked && !v?.pending ? (
                        <button type="button" onClick={() => onCycle(s, d)} className="flex h-full w-full items-center justify-center hover:bg-zinc-100" aria-label={`${s.name}, ${d}: ${v ? v.m : "no record"}. Change.`}>
                          {content}
                        </button>
                      ) : (
                        content
                      )}
                    </td>
                  );
                })}
                <td className="border-b border-zinc-100 px-2 text-right font-medium tabular-nums text-zinc-950">{p}</td>
                <td className="border-b border-zinc-100 px-2 text-right tabular-nums text-zinc-500">{a}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 && <p className="p-8 text-center text-sm text-zinc-500">No students match.</p>}
    </div>
  );
});

/** The header clock (ticks every second without re-rendering the register). */
function Clock({ tz }: { tz: string }) {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const t = setInterval(() => setNow(serverNow()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="tabular-nums text-zinc-700">
      {dtf("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: tz }).format(now)}, {hhmmss(now, tz)}
    </span>
  );
}

/* ---------------------------------------------------------------------
 *  Small pieces
 * ------------------------------------------------------------------- */

const LABEL: Record<ScanResult["kind"], string> = {
  ok: "Marked present",
  duplicate: "Already marked today",
  inactive: "Student is inactive",
  unknown: "Card not recognised",
  invalid: "Not a student card",
  early: "Not open yet",
  closed: "Attendance closed",
  dayoff: "Not a school day",
  conflict: "Absent mark kept",
  expired: "Scan too old",
  suspended: "Attendance paused",
};
const SHORT: Record<ScanResult["kind"], string> = {
  ok: "Present",
  duplicate: "Already",
  inactive: "Inactive",
  unknown: "Unknown",
  invalid: "Not a card",
  early: "Too early",
  closed: "Closed",
  dayoff: "Day off",
  conflict: "Kept absent",
  expired: "Too old",
  suspended: "Paused",
};

function SyncStatus({ online, pending, lastSync, tz, persistent }: { online: boolean; pending: number; lastSync: Date | null; tz: string; persistent: boolean }) {
  const text = online
    ? pending > 0
      ? `Online · sending ${pending}`
      : `Online · all sent${lastSync ? ` ${hhmm(lastSync, tz)}` : ""}`
    : pending > 0
      ? `Offline · ${pending} saved on this computer`
      : "Offline · scans are saved on this computer";
  return (
    <span className={`flex items-center gap-1.5 text-xs ${online ? "text-zinc-500" : "font-medium text-red-600"}`} title={persistent ? undefined : "This browser can't store data: keep this tab open until everything is sent."}>
      <span className={`h-2 w-2 rounded-full ${online ? (pending > 0 ? "bg-amber-500" : "bg-emerald-500") : "bg-red-500"}`} aria-hidden />
      {text}
      {!persistent && " (not stored)"}
    </span>
  );
}

function ResultCard({ entry, online }: { entry: Recent; online: boolean }) {
  const result = entry.result;
  if (!result) {
    return (
      <div className="rounded-md border-2 border-zinc-300 bg-white p-4" aria-live="assertive">
        <p className="text-base font-semibold text-zinc-700">Checking card…</p>
      </div>
    );
  }
  const good = result.kind === "ok";
  const soft = result.kind === "duplicate";
  const box = good ? "border-emerald-300 bg-emerald-50" : soft ? "border-zinc-300 bg-white" : "border-red-300 bg-red-50";
  const text = good ? "text-emerald-800" : soft ? "text-zinc-700" : "text-red-700";
  return (
    <div className={`rounded-md border-2 p-4 ${box}`} aria-live="assertive">
      <p className={`text-base font-semibold ${text}`}>
        {LABEL[result.kind]}
        {"time" in result && ` · ${result.time}`}
      </p>
      {"student" in result ? (
        <div className="mt-2 flex items-center gap-3">
          {result.student.photoKey && online ? (
            // eslint-disable-next-line @next/next/no-img-element -- private, session-protected image
            <img src={`/api/counter/photo/${result.student.id}?v=${encodeURIComponent(result.student.photoKey)}`} alt="" className="h-14 w-14 rounded-md object-cover ring-1 ring-black/10" />
          ) : null}
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold text-zinc-950">{result.student.fullName}</p>
            <p className="text-sm text-zinc-600">
              GR {result.student.studentCode}
              {result.student.className && ` · ${result.student.className}`}
            </p>
          </div>
        </div>
      ) : null}
      {"message" in result && <p className="mt-1 text-sm text-zinc-700">{result.message}</p>}
      {entry.pending && !online && <p className="mt-2 text-xs text-zinc-600">Saved on this computer. It is sent automatically when the internet is back.</p>}
      {result.kind === "unknown" && entry.pending && <p className="mt-2 text-xs text-zinc-600">It will be checked again with the server.</p>}
    </div>
  );
}

function WindowBadge({ win }: { win: WindowState | null }) {
  if (!win) return null;
  const map = {
    open: ["bg-emerald-50 text-emerald-800 ring-emerald-600/20", "Attendance open"],
    late: ["bg-amber-50 text-amber-800 ring-amber-600/25", `Late arrivals until ${"endsAt" in win ? win.endsAt : ""}`],
    before: ["bg-zinc-50 text-zinc-700 ring-zinc-500/20", `Opens at ${"opensAt" in win ? win.opensAt : ""}`],
    closed: ["bg-red-50 text-red-700 ring-red-600/20", `Window closed after ${"closedAt" in win ? win.closedAt : ""}`],
    dayoff: ["bg-zinc-50 text-zinc-700 ring-zinc-500/20", "Not a school day"],
  } as const;
  const [cls, label] = map[win.kind];
  return <span className={`rounded-md px-2 py-1 text-xs font-medium ring-1 ring-inset ${cls}`}>{label}</span>;
}
