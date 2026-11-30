/**
 * Load test: one school with 500 students and several counter computers.
 *
 *   npm run build && npx next start -p 3125          (in another terminal)
 *   npm run load-test -- --base http://localhost:3125 [--students 500] [--counters 4] [--keep]
 *
 * DATABASE_URL must point at the SAME database the app under test uses
 * (it creates the test school and checks the results there). Never point
 * this at production: use a local database or a separate Neon branch.
 *
 * The test school is named "Load test …" (slug e2e-load-…, the e2e test
 * marker); it is removed at the end unless --keep is given (the next
 * `npm run test:e2e` cleanup removes it too).
 *
 * Scenarios
 *   A  morning rush   every student scanned once, counters in parallel,
 *                     one request per scan (like the app when online)
 *   B  offline backlog yesterday's scans arrive late in batches of 50
 *   C  retry storm    all morning scans sent again (must change nothing)
 *   D  reads          register, dashboard, counter start-up and register data
 */
import { randomUUID } from "node:crypto";

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const BASE = arg("base", "http://localhost:3125")!;
const STUDENTS = Number(arg("students", "500"));
const COUNTERS = Number(arg("counters", "4"));
const KEEP = process.argv.includes("--keep");
process.env.E2E_BASE_URL = BASE;

type Kind = string;
const ms = (t0: bigint) => Number(process.hrtime.bigint() - t0) / 1e6;
function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
  return { n: s.length, p50: p(0.5), p95: p(0.95), max: s[s.length - 1] ?? 0, avg: s.reduce((a, b) => a + b, 0) / (s.length || 1) };
}
const fmt = (x: ReturnType<typeof stats>) => `n=${x.n}  avg ${x.avg.toFixed(0)} ms  p50 ${x.p50.toFixed(0)} ms  p95 ${x.p95.toFixed(0)} ms  max ${x.max.toFixed(0)} ms`;

async function main() {
  const { Client, sys, cleanup, db, testEmail, testPassword, uid, PLAN_PREFIX } = await import("../tests/e2e/lib");
  const { hashPassword } = await import("../src/lib/auth/password");
  const { newQrToken, qrPayload } = await import("../src/lib/students");
  const { addDays, dateOnlyToDb, startOfDayInZone, todayInZone } = await import("../src/lib/dates");
  const { dayCounts } = await import("../src/lib/attendance-store");
  const TZ = "Asia/Karachi";

  console.log(`Load test against ${BASE}: ${STUDENTS} students, ${COUNTERS} counters\n`);
  if (!(await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false))) throw new Error(`No app at ${BASE}`);

  // ---- Setup -------------------------------------------------------------
  const t0 = process.hrtime.bigint();
  const admin = { email: testEmail("load-admin"), password: testPassword() };
  const counter = { email: testEmail("load-counter"), password: testPassword() };
  const school = await sys(
    async (tx) => {
      const s = await tx.school.create({ data: { name: `Load test ${new Date().toISOString().slice(0, 16)}`, slug: `e2e-load-${uid()}`, timezone: TZ } });
      // Attendance needs a current subscription.
      const plan = await tx.plan.create({ data: { name: `${PLAN_PREFIX}load ${uid()}`, storageLimitBytes: BigInt(1024 ** 3), priceMinor: 0, currency: "PKR", billingPeriod: "MONTHLY" } });
      await tx.subscription.create({
        data: { schoolId: s.id, planId: plan.id, status: "ACTIVE", storageLimitBytes: plan.storageLimitBytes, priceMinor: 0, currency: "PKR", startsAt: new Date(Date.now() - 30 * 86400_000), endsAt: new Date(Date.now() + 30 * 86400_000) },
      });
      await tx.user.createMany({
        data: [
          { role: "SCHOOL_ADMIN", schoolId: s.id, email: admin.email, fullName: "Load Admin", passwordHash: await hashPassword(admin.password) },
          { role: "COUNTER", schoolId: s.id, email: counter.email, fullName: "Load Counter", passwordHash: await hashPassword(counter.password) },
        ],
      });
      const classes: { id: number }[] = [];
      for (let i = 0; i < Math.ceil(STUDENTS / 25); i++) {
        classes.push(await tx.classGroup.create({ data: { schoolId: s.id, grade: `Grade ${Math.floor(i / 2) + 1}`, section: i % 2 ? "B" : "A", name: `Grade ${Math.floor(i / 2) + 1} - ${i % 2 ? "B" : "A"}`, sortOrder: i } }));
      }
      await tx.student.createMany({
        data: Array.from({ length: STUDENTS }, (_, i) => ({
          schoolId: s.id,
          studentCode: `L-${10000 + i}`,
          fullName: `Load Student ${i + 1}`,
          rollNo: String((i % 25) + 1),
          classGroupId: classes[Math.floor(i / 25)].id,
          qrToken: newQrToken(),
          createdAt: new Date(Date.now() - 7 * 86400_000),
        })),
      });
      return s;
    },
  );
  const students = await sys((tx) => tx.student.findMany({ where: { schoolId: school.id }, select: { id: true, qrToken: true }, orderBy: { id: "asc" } }));
  console.log(`Setup: school #${school.id} with ${students.length} students in ${ms(t0).toFixed(0)} ms`);

  const counters = await Promise.all(
    Array.from({ length: COUNTERS }, async () => {
      const c = new Client();
      await c.login(counter.email, counter.password);
      return { c, device: randomUUID() };
    }),
  );
  const sync = (c: InstanceType<typeof Client>, device: string, events: { id: string; type: "scan" | "arrive"; code?: string; studentId?: number; at: string }[]) =>
    c.json<{ results: { id: string; result?: { kind: Kind }; error?: string }[] }>("/api/counter/sync", { deviceId: device, deviceName: "Load PC", sentAt: new Date().toISOString(), remaining: 0, events });

  const results: Record<string, unknown> = {};
  const kinds = (list: (Kind | undefined)[]) => list.reduce<Record<string, number>>((a, k) => ((a[k ?? "error"] = (a[k ?? "error"] ?? 0) + 1), a), {});

  // ---- A: morning rush ---------------------------------------------------
  const morning = students.map((s) => ({ id: randomUUID(), type: "scan" as const, code: qrPayload(s.qrToken), at: "" }));
  const latA: number[] = [];
  const kindA: (Kind | undefined)[] = [];
  const tA = process.hrtime.bigint();
  await Promise.all(
    counters.map(async ({ c, device }, k) => {
      for (let i = k; i < morning.length; i += COUNTERS) {
        const e = { ...morning[i], at: new Date().toISOString() };
        morning[i] = e;
        const t = process.hrtime.bigint();
        const r = await sync(c, device, [e]);
        latA.push(ms(t));
        kindA.push(r.data?.results[0]?.result?.kind);
      }
    }),
  );
  const durA = ms(tA);
  results.A = { ...stats(latA), totalMs: durA, scansPerSecond: (morning.length / durA) * 1000, outcomes: kinds(kindA) };
  console.log(`\nA  morning rush (${COUNTERS} counters, 1 scan per request)\n   ${fmt(stats(latA))}\n   ${morning.length} scans in ${(durA / 1000).toFixed(1)} s = ${((morning.length / durA) * 1000).toFixed(1)} scans/s · outcomes ${JSON.stringify(kinds(kindA))}`);

  // ---- B: offline backlog (yesterday) -------------------------------------
  const yesterday = addDays(todayInZone(TZ), -1);
  const base = startOfDayInZone(yesterday, TZ).getTime() + 8 * 3600_000;
  const backlog = students.map((s, i) => ({ id: randomUUID(), type: "scan" as const, code: qrPayload(s.qrToken), at: new Date(base + i * 2000).toISOString() }));
  const latB: number[] = [];
  const kindB: (Kind | undefined)[] = [];
  const tB = process.hrtime.bigint();
  const devicesB = counters.slice(0, Math.max(1, Math.min(2, COUNTERS)));
  await Promise.all(
    devicesB.map(async ({ c }, k) => {
      const mine = backlog.filter((_, i) => i % devicesB.length === k);
      const device = randomUUID();
      for (let i = 0; i < mine.length; i += 50) {
        const t = process.hrtime.bigint();
        const r = await sync(c, device, mine.slice(i, i + 50));
        latB.push(ms(t));
        kindB.push(...(r.data?.results ?? []).map((x) => x.result?.kind));
      }
    }),
  );
  const durB = ms(tB);
  results.B = { ...stats(latB), totalMs: durB, scansPerSecond: (backlog.length / durB) * 1000, outcomes: kinds(kindB) };
  console.log(`\nB  offline backlog (${devicesB.length} computers, batches of 50)\n   per batch: ${fmt(stats(latB))}\n   ${backlog.length} scans in ${(durB / 1000).toFixed(1)} s = ${((backlog.length / durB) * 1000).toFixed(1)} scans/s · outcomes ${JSON.stringify(kinds(kindB))}`);

  // ---- C: retry storm (idempotency under load) -----------------------------
  const latC: number[] = [];
  const kindC: (Kind | undefined)[] = [];
  const tC = process.hrtime.bigint();
  let next = 0;
  await Promise.all(
    Array.from({ length: 8 }, async (_, w) => {
      const { c, device } = counters[w % counters.length];
      while (next < morning.length) {
        const e = morning[next++];
        const t = process.hrtime.bigint();
        const r = await sync(c, device, [e]);
        latC.push(ms(t));
        kindC.push(r.data?.results[0]?.result?.kind);
      }
    }),
  );
  results.C = { ...stats(latC), totalMs: ms(tC), outcomes: kinds(kindC) };
  console.log(`\nC  retry storm (all morning scans again, 8 at a time)\n   ${fmt(stats(latC))} · outcomes ${JSON.stringify(kinds(kindC))}`);

  // ---- D: reads ----------------------------------------------------------------
  const a = new Client();
  await a.login(admin.email, admin.password);
  const reads: [string, InstanceType<typeof Client>, string][] = [
    ["School Admin register (100 rows/page, closes yesterday on first load)", a, "/school/attendance"],
    ["School Admin dashboard", a, "/school"],
    ["Counter start-up (whole student list)", counters[0].c, "/api/counter/bootstrap"],
    ["Counter register data (month)", counters[0].c, `/api/counter/marks?month=${todayInZone(TZ).slice(0, 7)}`],
  ];
  const D: Record<string, unknown> = {};
  console.log("\nD  reads (5 times each)");
  for (const [label, c, path] of reads) {
    const lat: number[] = [];
    let bytes = 0;
    for (let i = 0; i < 5; i++) {
      const t = process.hrtime.bigint();
      const r = await c.get(path);
      lat.push(ms(t));
      bytes = r.html.length;
      if (r.status !== 200) throw new Error(`${path} answered ${r.status}`);
    }
    D[path] = { ...stats(lat), kb: bytes / 1024 };
    console.log(`   ${label}: ${fmt(stats(lat))} · ${(bytes / 1024).toFixed(0)} KB`);
  }
  results.D = D;

  // ---- Verify --------------------------------------------------------------------
  const check = await sys(async (tx) => ({
    today: (await dayCounts(tx, school.id, todayInZone(TZ))).present,
    yesterday: (await dayCounts(tx, school.id, yesterday)).present,
    scanLog: await tx.scanEvent.count({ where: { schoolId: school.id } }),
    closedYesterday: (await tx.attendanceDay.findUnique({ where: { schoolId_date: { schoolId: school.id, date: dateOnlyToDb(yesterday) } } }))?.status ?? "open",
  }));
  results.verify = check;
  const ok = check.today === STUDENTS && check.yesterday === STUDENTS && check.scanLog === 2 * STUDENTS;
  console.log(`\nVerify: present today ${check.today}/${STUDENTS}, yesterday ${check.yesterday}/${STUDENTS}, scan log ${check.scanLog} (expected ${2 * STUDENTS}), yesterday ${check.closedYesterday} -> ${ok ? "OK" : "MISMATCH"}`);
  console.log(`\nRESULTS ${JSON.stringify(results)}`);

  if (!KEEP) await cleanup();
  else console.log(`Kept the test school #${school.id} (the next e2e test run removes it).`);
  await db.$disconnect();
  if (!ok) process.exit(1);
}

main().catch((e) => {
  console.error("Load test failed:", e);
  process.exit(1);
});
