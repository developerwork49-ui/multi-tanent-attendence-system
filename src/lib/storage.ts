import "server-only";
import { systemDb, type Tx } from "@/lib/db";
import { isCurrent } from "@/lib/billing";

/*
 * Storage engine: how much space a school uses, and its quota.
 *
 * Usage is measured on the LIVE PostgreSQL database. For every table that
 * holds school data (every table with a school_id column) PostgreSQL
 * reports its real size on disk:
 *
 *   data      the table's rows                     pg_relation_size
 *   indexes   all its indexes                      pg_indexes_size
 *   overhead  large values stored separately       pg_table_size - data
 *             (TOAST, e.g. photos), free-space and visibility maps
 *
 * PostgreSQL stores tables, not schools, so each school gets its share of
 * every table by its share of the table's rows (photos: by their exact
 * bytes). Added up over all schools, plus the rows that belong to no
 * school ("platform") and the database's own files ("system"), this is
 * exactly the database size - see databaseBreakdown().
 *
 * Quota = the school's custom quota (set by the Super Admin), otherwise
 * the storage limit of its CURRENT subscription. No current subscription
 * and no custom quota => no room for new data. (Without a current
 * subscription attendance is paused too - but by lib/plan-access, not by
 * the quota.)
 *
 * Attendance is never blocked by the quota: a school must always be able
 * to take attendance. The quota blocks NEW students, imports and photos.
 */

/** Estimated space for one new student row including its index entries (checked before adding). */
export const NEW_STUDENT_BYTES = 1024;

/** Show a warning from this fraction of the quota. */
export const WARN_AT = 0.8;

export type UsagePart = { data: number; indexes: number; overhead: number; total: number };
export type Usage = UsagePart & {
  /** By area (each = data + indexes + overhead). */
  students: number;
  attendance: number;
  photos: number;
  other: number;
  /** Per table, largest first. */
  tables: (UsagePart & { name: string; rows: number })[];
};

/** Where each school table is counted. */
const AREA: Record<string, "students" | "attendance" | "photos"> = {
  students: "students",
  attendance_months: "attendance",
  attendance_days: "attendance",
  scan_events: "attendance",
  counter_devices: "attendance",
  student_photos: "photos",
};
const SAFE = /^[a-z_][a-z0-9_]*$/;

type TableStat = { name: string; main: number; table: number; indexes: number; live: number; schoolIdNullable: boolean };

/** Real sizes of every table with a school_id column (catalog data: not limited by Row-Level Security). */
async function schoolTableStats(tx: Tx): Promise<TableStat[]> {
  const rows = await tx.$queryRaw<{ name: string; main: bigint; tbl: bigint; idx: bigint; live: bigint; nullable: boolean }[]>`
    SELECT c.relname AS name,
           pg_relation_size(c.oid) AS main,
           pg_table_size(c.oid) AS tbl,
           pg_indexes_size(c.oid) AS idx,
           coalesce(s.n_live_tup, 0) AS live,
           NOT a.attnotnull AS nullable
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'school_id' AND NOT a.attisdropped
    LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
    WHERE n.nspname = 'public' AND c.relkind = 'r'`;
  return rows
    .filter((r) => SAFE.test(r.name))
    .map((r) => ({ name: r.name, main: Number(r.main), table: Number(r.tbl), indexes: Number(r.idx), live: Number(r.live), schoolIdNullable: r.nullable }));
}

/** One school's part of one table. */
function allocate(t: TableStat, rows: number, photoBytes: number): UsagePart {
  const share = rows === 0 ? 0 : rows / Math.max(t.live, rows, 1);
  const data = t.main * share;
  const indexes = t.indexes * share;
  // Photos live in TOAST: charge their exact bytes (capped at what the table really holds).
  const overhead = t.name === "student_photos" ? Math.min(t.table - t.main, photoBytes) : (t.table - t.main) * share;
  return { data, indexes, overhead, total: data + indexes + overhead };
}

function summarize(stats: TableStat[], rowsOf: (table: string) => number, photoBytes: number): Usage {
  const tables = stats
    .map((t) => ({ name: t.name, rows: rowsOf(t.name), ...allocate(t, rowsOf(t.name), photoBytes) }))
    .map((t) => ({ ...t, data: Math.round(t.data), indexes: Math.round(t.indexes), overhead: Math.round(t.overhead), total: Math.round(t.total) }))
    .sort((a, b) => b.total - a.total);
  const sum = (f: (t: (typeof tables)[number]) => number) => tables.reduce((a, t) => a + f(t), 0);
  const area = (k: string) => sum((t) => ((AREA[t.name] ?? "other") === k ? t.total : 0));
  return {
    data: sum((t) => t.data),
    indexes: sum((t) => t.indexes),
    overhead: sum((t) => t.overhead),
    total: sum((t) => t.total),
    students: area("students"),
    attendance: area("attendance"),
    photos: area("photos"),
    other: area("other"),
    tables,
  };
}

/** Measures one school's usage on the live database. Works in school scope (own school) and platform scope. */
export async function measureUsage(tx: Tx, schoolId: number): Promise<Usage> {
  const stats = await schoolTableStats(tx);
  const sql =
    stats.map((t) => `SELECT '${t.name}' AS t, count(*)::bigint AS n FROM "${t.name}" WHERE school_id = $1`).join(" UNION ALL ") +
    ` UNION ALL SELECT '#photo_bytes' AS t, coalesce(sum(bytes), 0)::bigint AS n FROM student_photos WHERE school_id = $1`;
  const counts = new Map((await tx.$queryRawUnsafe<{ t: string; n: bigint }[]>(sql, schoolId)).map((r) => [r.t, Number(r.n)]));
  return summarize(stats, (t) => counts.get(t) ?? 0, counts.get("#photo_bytes") ?? 0);
}

/** Every school's usage at once (Super Admin; platform scope). Same rules as measureUsage. */
export async function measureAllSchools(tx: Tx): Promise<Map<number, Usage>> {
  const stats = await schoolTableStats(tx);
  const byTable = new Map<string, Map<number, number>>();
  for (const t of stats) {
    const rows = await tx.$queryRawUnsafe<{ s: number | null; n: bigint }[]>(`SELECT school_id AS s, count(*)::bigint AS n FROM "${t.name}" GROUP BY school_id`);
    byTable.set(t.name, new Map(rows.filter((r) => r.s !== null).map((r) => [r.s!, Number(r.n)])));
  }
  const photos = new Map(
    (await tx.$queryRaw<{ s: number; n: bigint }[]>`SELECT school_id AS s, coalesce(sum(bytes), 0)::bigint AS n FROM student_photos GROUP BY school_id`).map((r) => [r.s, Number(r.n)]),
  );
  const schools = await tx.school.findMany({ select: { id: true } });
  return new Map(schools.map((s) => [s.id, summarize(stats, (t) => byTable.get(t)?.get(s.id) ?? 0, photos.get(s.id) ?? 0)]));
}

export type DatabaseBreakdown = {
  /** pg_database_size: the whole database. */
  databaseBytes: number;
  /** All schools' data (data + indexes + overhead). */
  schools: number;
  /** Rows that belong to no school: logins of the platform team, sessions, plans, settings, platform logs, requests of new customers. */
  platform: number;
  /** PostgreSQL's own files: system catalog and free space inside the database. */
  system: number;
};

/**
 * The live database size split into schools + platform + system. The three
 * parts always add up to the database size. Cheap (catalog data plus a
 * count of rows without a school on the few tables that allow that).
 */
export async function databaseBreakdown(tx: Tx): Promise<DatabaseBreakdown> {
  const [[db], [all]] = await Promise.all([
    tx.$queryRaw<{ bytes: bigint }[]>`SELECT pg_database_size(current_database()) AS bytes`,
    tx.$queryRaw<{ bytes: bigint }[]>`
      SELECT coalesce(sum(pg_total_relation_size(c.oid)), 0) AS bytes
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'`,
  ]);
  const stats = await schoolTableStats(tx);
  let schools = 0;
  for (const t of stats) {
    let schoolRows = t.live;
    if (t.schoolIdNullable && t.live > 0) {
      const [r] = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM "${t.name}" WHERE school_id IS NULL`);
      schoolRows = Math.max(0, t.live - Number(r.n));
    }
    schools += t.live > 0 ? (t.table + t.indexes) * Math.min(1, schoolRows / t.live) : 0;
  }
  const databaseBytes = Number(db.bytes);
  const tablesTotal = Number(all.bytes);
  schools = Math.round(Math.min(schools, tablesTotal));
  return { databaseBytes, schools, platform: tablesTotal - schools, system: Math.max(0, databaseBytes - tablesTotal) };
}

export type Quota = {
  limit: number | null;
  source: "custom" | "plan" | "none";
};

/** The school's storage limit in bytes (null = no plan and no custom quota). */
export async function getQuota(tx: Tx, schoolId: number): Promise<Quota> {
  const school = await tx.school.findUnique({
    where: { id: schoolId },
    select: {
      storageQuotaOverrideBytes: true,
      subscriptions: {
        where: { status: { in: ["ACTIVE", "TRIAL"] } },
        select: { status: true, startsAt: true, endsAt: true, storageLimitBytes: true },
      },
    },
  });
  if (school?.storageQuotaOverrideBytes) return { limit: Number(school.storageQuotaOverrideBytes), source: "custom" };
  const sub = school?.subscriptions.find((s) => isCurrent(s));
  if (sub) return { limit: Number(sub.storageLimitBytes), source: "plan" };
  return { limit: null, source: "none" };
}

export type StatusFields = {
  quota: Quota;
  /** 0..100+ (null when there is no quota). */
  percent: number | null;
  level: "ok" | "warning" | "full" | "none";
  remaining: number;
};
export type StorageStatus = Usage & StatusFields;

export async function storageStatus(tx: Tx, schoolId: number): Promise<StorageStatus> {
  const [usage, quota] = await Promise.all([measureUsage(tx, schoolId), getQuota(tx, schoolId)]);
  return describe(usage, quota);
}

export function describe<U extends { total: number }>(usage: U, quota: Quota): U & StatusFields {
  if (quota.limit === null) return { ...usage, quota, percent: null, level: "none", remaining: 0 };
  const percent = Math.round((usage.total / quota.limit) * 1000) / 10;
  const level = usage.total >= quota.limit ? "full" : usage.total >= quota.limit * WARN_AT ? "warning" : "ok";
  return { ...usage, quota, percent, level, remaining: Math.max(0, quota.limit - usage.total) };
}

export class QuotaError extends Error {}

/**
 * Throws QuotaError if adding `extraBytes` would exceed the school's quota.
 * Call INSIDE the same transaction that writes the data.
 */
export async function assertRoom(tx: Tx, schoolId: number, extraBytes: number): Promise<StorageStatus> {
  const status = await storageStatus(tx, schoolId);
  if (status.quota.limit === null) {
    throw new QuotaError("Your school has no active subscription, so new data cannot be added. Please contact the platform administrator.");
  }
  if (status.total + extraBytes > status.quota.limit) {
    throw new QuotaError(
      status.level === "full"
        ? "Your storage is full. Remove photos or old students, or ask the platform administrator for more storage."
        : "Not enough storage left for this. Please ask the platform administrator for more storage.",
    );
  }
  return status;
}

/**
 * Saves the latest measurement on the school row (shown in the Super Admin
 * panel). School Admins cannot write the schools table, so this internal
 * bookkeeping runs in system scope for the given (already verified) school.
 */
export async function saveUsage(schoolId: number, totalBytes: number): Promise<void> {
  try {
    await systemDb((tx) =>
      tx.school.update({
        where: { id: schoolId },
        data: { storageUsedBytes: BigInt(Math.max(0, Math.round(totalBytes))), storageCalculatedAt: new Date() },
      }),
    );
  } catch (error) {
    console.error("saveUsage failed", schoolId, error);
  }
}

/** Saves a fresh measurement when the stored one is older than 10 minutes. */
export async function saveUsageIfStale(schoolId: number, calculatedAt: Date | null, totalBytes: number): Promise<void> {
  if (calculatedAt && Date.now() - calculatedAt.getTime() < 10 * 60_000) return;
  await saveUsage(schoolId, totalBytes);
}
