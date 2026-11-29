"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { daysOfMonth, monthLabel, shiftMonth, todayInZone, weekday } from "@/lib/dates";
import { windowState, type Schedule, type WindowState } from "@/lib/attendance-window";
import type { ScanResult } from "@/lib/scan-types";
import { QrCamera } from "@/components/qr-camera";
import { LogoMark } from "@/components/icons";
import { Button, checkClass, inputBase } from "@/components/ui";
import { logout } from "@/lib/auth/actions";

/* ---------------------------------------------------------------------
 *  Types and data loading
 * ------------------------------------------------------------------- */

type Student = { id: number; name: string; gr: string; roll: string | null; classId: number | null; active: boolean; photo: string | null };
type Boot = {
  operator: { id: number; name: string };
  school: { id: number; name: string; timezone: string };
  schedule: Schedule;
  classes: { id: number; name: string }[];
  students: Student[];
};
type Mark = "P" | "A";
/** studentId -> day of month -> mark */
type Marks = Map<number, Map<number, { m: Mark; t: string }>>;
type Recent = { key: number; at: string; result: ScanResult };

const WEEKDAY = ["S", "M", "T", "W", "T", "F", "S"];

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 401) throw new SignedOut();
  const data = (await res.json()) as T & { ok?: boolean; error?: string };
  if (!res.ok && data?.error) throw new Error(data.error);
  return data;
}
class SignedOut extends Error {}

function parseBoot(d: { operator: Boot["operator"]; school: Boot["school"]; schedule: Schedule; classes: Boot["classes"]; students: unknown[][] }): Boot {
  return {
    ...d,
    students: d.students.map((r) => ({ id: r[0] as number, name: r[1] as string, gr: r[2] as string, roll: r[3] as string | null, classId: r[4] as number | null, active: r[5] as boolean, photo: r[6] as string | null })),
  };
}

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

/* ---------------------------------------------------------------------
 *  The app
 * ------------------------------------------------------------------- */

export function CounterApp() {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [month, setMonth] = useState<string>("");
  const [marks, setMarks] = useState<Marks>(new Map());
  const [classId, setClassId] = useState<string>("all");
  const [filter, setFilter] = useState("");
  const [edit, setEdit] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [recent, setRecent] = useState<Recent[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(true);
  const scanRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const tz = boot?.school.timezone ?? "UTC";
  const today = boot ? todayInZone(tz, now) : "";

  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOut) setSignedOut(true);
    else if (e instanceof TypeError) setOnline(false);
    else setLoadError(e instanceof Error ? e.message : "Something went wrong.");
  }, []);

  const loadMarks = useCallback(
    async (m: string) => {
      try {
        const d = await api<{ marks: [number, number, Mark, string][] }>(`/api/counter/marks?month=${m}`);
        const next: Marks = new Map();
        for (const [sid, day, mk, t] of d.marks) {
          if (!next.has(sid)) next.set(sid, new Map());
          next.get(sid)!.set(day, { m: mk, t });
        }
        setMarks(next);
        setOnline(true);
      } catch (e) {
        fail(e);
      }
    },
    [fail],
  );

  // First load: roster, then this month's marks.
  useEffect(() => {
    api<Parameters<typeof parseBoot>[0] & { today: string }>("/api/counter/bootstrap")
      .then((d) => {
        setBoot(parseBoot(d));
        setMonth(d.today.slice(0, 7));
        return loadMarks(d.today.slice(0, 7));
      })
      .catch(fail);
  }, [fail, loadMarks]);

  /** Show another month (and load its marks). */
  const changeMonth = useCallback(
    (m: string) => {
      setMonth(m);
      loadMarks(m);
    },
    [loadMarks],
  );

  // Clock, and refresh this month's marks so other counters' scans appear.
  useEffect(() => {
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(clock);
  }, []);
  useEffect(() => {
    if (!month || !today || month !== today.slice(0, 7)) return;
    const refresh = setInterval(() => loadMarks(month), 20_000);
    return () => clearInterval(refresh);
  }, [month, today, loadMarks]);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  const className = useMemo(() => new Map((boot?.classes ?? []).map((c) => [c.id, c.name])), [boot]);
  const win: WindowState | null = boot ? windowState(boot.schedule, tz, now) : null;

  /** Puts a mark into the on-screen register right away. */
  const setLocalMark = useCallback(
    (studentId: number, date: string, mark: Mark | null, time: string) => {
      if (date.slice(0, 7) !== month) return;
      const day = Number(date.slice(8));
      setMarks((prev) => {
        const next = new Map(prev);
        const row = new Map(next.get(studentId) ?? []);
        if (mark) row.set(day, { m: mark, t: time });
        else row.delete(day);
        next.set(studentId, row);
        return next;
      });
    },
    [month],
  );

  const handleResult = useCallback(
    (date: string, result: ScanResult) => {
      beep(result.kind);
      const at = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: tz }).format(new Date());
      setRecent((r) => [{ key: ++seq.current, at, result }, ...r].slice(0, 25));
      if (result.kind === "ok" || result.kind === "duplicate") setLocalMark(result.student.id, date, "P", result.time);
    },
    [tz, setLocalMark],
  );

  /** A card was scanned (camera or handheld scanner). */
  const scan = useCallback(
    async (code: string) => {
      setBusy(true);
      try {
        const d = await api<{ date: string; result: ScanResult }>("/api/counter/mark", { type: "scan", code });
        handleResult(d.date, d.result);
        setOnline(true);
      } catch (e) {
        fail(e);
      } finally {
        setBusy(false);
        scanRef.current?.focus();
      }
    },
    [handleResult, fail],
  );

  /** A student without a card, found by search. */
  const arrive = useCallback(
    async (studentId: number) => {
      setBusy(true);
      try {
        const d = await api<{ date: string; result: ScanResult }>("/api/counter/mark", { type: "arrive", studentId });
        handleResult(d.date, d.result);
        setQuery("");
        setOnline(true);
      } catch (e) {
        fail(e);
      } finally {
        setBusy(false);
        scanRef.current?.focus();
      }
    },
    [handleResult, fail],
  );

  /** Register correction: blank -> P -> A -> blank. */
  const cycle = useCallback(
    async (s: Student, date: string) => {
      const day = Number(date.slice(8));
      const before = marks.get(s.id)?.get(day)?.m ?? null;
      const next: Mark | null = before === null ? "P" : before === "P" ? "A" : null;
      setLocalMark(s.id, date, next, "");
      try {
        await api("/api/counter/mark", { type: "set", studentId: s.id, date, status: next });
      } catch (e) {
        setLocalMark(s.id, date, before, "");
        fail(e);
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

  if (signedOut) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <div className="max-w-sm text-center">
          <p className="text-lg font-semibold text-zinc-950">You are signed out</p>
          <p className="mt-1 text-sm text-zinc-500">Sign in again with the counter login.</p>
          <a href="/login" className="mt-4 inline-flex h-9 items-center rounded-md bg-zinc-900 px-4 text-sm font-medium text-white">
            Sign in
          </a>
        </div>
      </div>
    );
  }
  if (!boot) {
    return <div className="flex flex-1 items-center justify-center text-sm text-zinc-500">{loadError ?? "Loading the register…"}</div>;
  }

  const days = month ? daysOfMonth(month) : [];
  const f = filter.trim().toLowerCase();
  const rows = boot.students
    .filter((s) => s.active)
    .filter((s) => classId === "all" || (classId === "none" ? s.classId === null : s.classId === Number(classId)))
    .filter((s) => !f || s.name.toLowerCase().includes(f) || s.gr.toLowerCase().includes(f) || (s.roll ?? "").toLowerCase() === f)
    .sort((a, b) => (className.get(a.classId ?? 0) ?? "~").localeCompare(className.get(b.classId ?? 0) ?? "~") || (a.roll ?? "").localeCompare(b.roll ?? "", undefined, { numeric: true }) || a.name.localeCompare(b.name));
  const todayDay = month === today.slice(0, 7) ? Number(today.slice(8)) : null;
  const presentToday = todayDay ? [...marks.values()].filter((r) => r.get(todayDay)?.m === "P").length : 0;
  const activeCount = boot.students.filter((s) => s.active).length;
  const last = recent[0]?.result;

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
        <div className="ml-auto flex items-center gap-4 text-sm">
          <span className={`flex items-center gap-1.5 text-xs ${online ? "text-zinc-500" : "font-medium text-red-600"}`}>
            <span className={`h-2 w-2 rounded-full ${online ? "bg-emerald-500" : "bg-red-500"}`} aria-hidden />
            {online ? "Online" : "No connection"}
          </span>
          <span className="tabular-nums text-zinc-700">
            {new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: tz }).format(now)}
          </span>
          <span className="text-zinc-500">{boot.operator.name}</span>
          <form action={logout}>
            <button type="submit" className="text-sm font-medium text-zinc-600 hover:text-zinc-950">
              Sign out
            </button>
          </form>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left: scanning and search */}
        <aside className="flex w-full shrink-0 flex-col gap-4 border-b border-zinc-200 bg-zinc-50 p-4 lg:w-96 lg:border-b-0 lg:border-r">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-zinc-500">Present today</span>
            <span className="text-3xl font-semibold tabular-nums tracking-tight text-zinc-950">
              {presentToday}
              <span className="text-base font-normal text-zinc-400"> / {activeCount}</span>
            </span>
          </div>
          <form onSubmit={onScanSubmit}>
            <label htmlFor="scan" className="text-sm font-medium text-zinc-900">
              Scan card, or type GR No., roll no. or name
            </label>
            <input
              id="scan"
              ref={scanRef}
              autoFocus
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Waiting for a scan…"
              className={`${inputBase} mt-1.5 block w-full py-2.5 text-base`}
            />
          </form>
          {matches.length > 0 && (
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
                  <Button type="button" variant="secondary" className="h-8 shrink-0" disabled={busy} onClick={() => arrive(s.id)}>
                    Present
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {last && <ResultCard result={last} />}
          <QrCamera onCode={scan} />
          {recent.length > 0 && (
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-zinc-200 bg-white">
              <p className="border-b border-zinc-100 px-3 py-2 text-xs font-medium text-zinc-500">This session</p>
              <ul className="max-h-64 divide-y divide-zinc-100 overflow-y-auto text-sm">
                {recent.map((r) => (
                  <li key={r.key} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <span className="truncate text-zinc-900">{"student" in r.result ? r.result.student.fullName : LABEL[r.result.kind]}</span>
                    <span className={`shrink-0 text-xs tabular-nums ${r.result.kind === "ok" ? "text-emerald-700" : r.result.kind === "duplicate" ? "text-zinc-500" : "text-red-600"}`}>
                      {SHORT[r.result.kind]} · {r.at}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>

        {/* Right: the register */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-2.5">
            <label className="sr-only" htmlFor="class">
              Class
            </label>
            <select id="class" value={classId} onChange={(e) => setClassId(e.target.value)} className={`${inputBase} w-auto`}>
              <option value="all">All classes</option>
              {boot.classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value="none">No class</option>
            </select>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => changeMonth(shiftMonth(month, -1))} className="h-9 rounded-md px-2.5 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50" aria-label="Previous month">
                ←
              </button>
              <span className="w-32 text-center text-sm font-medium text-zinc-950">{monthLabel(month)}</span>
              <button
                type="button"
                onClick={() => changeMonth(shiftMonth(month, 1))}
                disabled={month >= today.slice(0, 7)}
                className="h-9 rounded-md px-2.5 ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50 disabled:opacity-40"
                aria-label="Next month"
              >
                →
              </button>
            </div>
            <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find in register: name, GR No., roll" className={`${inputBase} w-64`} />
            <span className="text-sm text-zinc-500">{rows.length} students</span>
            <label className="ml-auto flex items-center gap-2 text-sm text-zinc-700">
              <input type="checkbox" checked={edit} onChange={(e) => setEdit(e.target.checked)} className={checkClass} />
              Edit marks
            </label>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            <table className="border-separate border-spacing-0 text-xs">
              <thead>
                <tr>
                  <th scope="col" className="sticky left-0 top-0 z-30 min-w-52 border-b border-r border-zinc-200 bg-zinc-50 px-3 py-2 text-left font-medium text-zinc-500">
                    Student
                  </th>
                  <th scope="col" className="sticky top-0 z-20 border-b border-r border-zinc-200 bg-zinc-50 px-2 py-2 text-left font-medium text-zinc-500">
                    GR No.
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
                        <span className="block max-w-52 truncate text-[13px] font-medium text-zinc-950">{s.name}</span>
                        <span className="text-[11px] text-zinc-500">
                          {s.classId ? className.get(s.classId) : "No class"}
                          {s.roll && ` · Roll ${s.roll}`}
                        </span>
                      </th>
                      <td className="border-b border-r border-zinc-100 px-2 tabular-nums text-zinc-600">{s.gr}</td>
                      {days.map((d) => {
                        const day = Number(d.slice(8));
                        const v = row?.get(day);
                        const future = d > today;
                        const weekend = weekday(d) === 0 || weekday(d) === 6;
                        const bg = v?.m === "A" ? "bg-red-50" : d === today ? "bg-zinc-50" : weekend ? "bg-sticky-weekend" : "";
                        const content = v ? (
                          <span className={`text-[13px] font-semibold ${v.m === "P" ? "text-emerald-700" : "text-red-600"}`} title={v.t ? `${v.m === "P" ? "Present" : "Absent"} · ${v.t}` : undefined}>
                            {v.m}
                          </span>
                        ) : (
                          <span className="text-zinc-300">·</span>
                        );
                        return (
                          <td key={d} className={`h-9 border-b border-r border-zinc-100 p-0 text-center ${bg}`}>
                            {edit && !future ? (
                              <button type="button" onClick={() => cycle(s, d)} className="flex h-full w-full items-center justify-center hover:bg-zinc-100" aria-label={`${s.name}, ${d}: ${v ? v.m : "no record"}. Change.`}>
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
        </section>
      </div>
    </div>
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
};

function ResultCard({ result }: { result: ScanResult }) {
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
          {result.student.photoKey ? (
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
      ) : (
        "message" in result && <p className="mt-1 text-sm text-zinc-700">{result.message}</p>
      )}
    </div>
  );
}

function WindowBadge({ win }: { win: WindowState | null }) {
  if (!win) return null;
  const map = {
    open: ["bg-emerald-50 text-emerald-800 ring-emerald-600/20", "Attendance open"],
    late: ["bg-amber-50 text-amber-800 ring-amber-600/25", `Late arrivals until ${"endsAt" in win ? win.endsAt : ""}`],
    before: ["bg-zinc-50 text-zinc-700 ring-zinc-500/20", `Opens at ${"opensAt" in win ? win.opensAt : ""}`],
    closed: ["bg-zinc-50 text-zinc-700 ring-zinc-500/20", `Closed since ${"closedAt" in win ? win.closedAt : ""}`],
    dayoff: ["bg-zinc-50 text-zinc-700 ring-zinc-500/20", "Not a school day"],
  } as const;
  const [cls, label] = map[win.kind];
  return <span className={`rounded-md px-2 py-1 text-xs font-medium ring-1 ring-inset ${cls}`}>{label}</span>;
}
