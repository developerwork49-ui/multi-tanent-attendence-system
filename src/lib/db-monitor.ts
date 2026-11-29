import "server-only";
import type { Tx } from "@/lib/db";

/*
 * Database monitoring for the Super Admin.
 *
 *   measureDatabase()  REAL numbers from PostgreSQL: database size and the
 *                      size of every table (data + indexes + TOAST).
 *   snapshots          one measurement per day, to show growth.
 *   schoolEstimates()  ESTIMATES: PostgreSQL only knows sizes per table,
 *                      not per school. Each school gets its share of a
 *                      table's real size by its share of that table's rows
 *                      (photos: by photo bytes). Rows without a school
 *                      (users, sessions, plans, platform logs...) count as
 *                      "platform".
 *
 * Runs in the platform scope (Super Admin) or the system scope (daily job).
 */

export type TableSize = { name: string; bytes: number; tableBytes: number; indexBytes: number; rows: number };
/** How the RUNNING app connects: a limited role (good) or the tables' owner, who could switch Row-Level Security off. */
export type DbRole = { name: string; ownsTables: boolean; bypassesRls: boolean };
export type DbMeasure = { databaseBytes: number; version: string; tables: TableSize[]; measuredAt: Date; role: DbRole };

const SAFE_NAME = /^[a-z_][a-z0-9_]*$/;

export async function measureDatabase(tx: Tx): Promise<DbMeasure> {
  const [[db], tables, [role]] = await Promise.all([
    tx.$queryRaw<{ bytes: bigint; version: string }[]>`SELECT pg_database_size(current_database()) AS bytes, current_setting('server_version') AS version`,
    tx.$queryRaw<{ name: string; total: bigint; table_bytes: bigint; index_bytes: bigint; rows: bigint }[]>`
      SELECT c.relname AS name,
             pg_total_relation_size(c.oid) AS total,
             pg_relation_size(c.oid) AS table_bytes,
             pg_indexes_size(c.oid) AS index_bytes,
             coalesce(s.n_live_tup, 0) AS rows
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      ORDER BY pg_total_relation_size(c.oid) DESC`,
    tx.$queryRaw<{ name: string; owns: boolean; bypass: boolean }[]>`
      SELECT current_user AS name,
             EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'students' AND pg_has_role(current_user, tableowner, 'USAGE')) AS owns,
             (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = current_user) AS bypass`,
  ]);
  return {
    databaseBytes: Number(db.bytes),
    version: db.version,
    measuredAt: new Date(),
    role: { name: role.name, ownsTables: role.owns, bypassesRls: role.bypass },
    tables: tables.map((t) => ({ name: t.name, bytes: Number(t.total), tableBytes: Number(t.table_bytes), indexBytes: Number(t.index_bytes), rows: Number(t.rows) })),
  };
}

/** Saves today's measurement. */
export async function takeSnapshot(tx: Tx, m?: DbMeasure) {
  const measure = m ?? (await measureDatabase(tx));
  return tx.dbSizeSnapshot.create({
    data: { databaseBytes: BigInt(measure.databaseBytes), tables: measure.tables.map((t) => ({ name: t.name, bytes: t.bytes, rows: t.rows })) },
  });
}

/** Takes a snapshot when the newest one is older than `hours` (default 20 h, i.e. about daily). */
export async function snapshotIfStale(tx: Tx, hours = 20, m?: DbMeasure): Promise<boolean> {
  const last = await tx.dbSizeSnapshot.findFirst({ orderBy: { takenAt: "desc" }, select: { takenAt: true } });
  if (last && Date.now() - last.takenAt.getTime() < hours * 3600_000) return false;
  await takeSnapshot(tx, m);
  return true;
}

export type Growth = {
  points: { takenAt: Date; bytes: number; change: number | null }[];
  /** Average growth per day over the period shown (null with fewer than 2 snapshots a day apart). */
  perDay: number | null;
  /** Days until the limit at that pace (null if no limit, no growth, or unknown). */
  daysLeft: number | null;
};

export async function growth(tx: Tx, limitBytes: number | null, currentBytes: number, days = 60): Promise<Growth> {
  const rows = await tx.dbSizeSnapshot.findMany({
    where: { takenAt: { gte: new Date(Date.now() - days * 86400_000) } },
    orderBy: { takenAt: "asc" },
    select: { takenAt: true, databaseBytes: true },
  });
  const points = rows.map((r, i) => ({ takenAt: r.takenAt, bytes: Number(r.databaseBytes), change: i ? Number(r.databaseBytes) - Number(rows[i - 1].databaseBytes) : null }));
  let perDay: number | null = null;
  if (rows.length >= 2) {
    const first = rows[0];
    const last = rows[rows.length - 1];
    const spanDays = (last.takenAt.getTime() - first.takenAt.getTime()) / 86400_000;
    if (spanDays >= 0.9) perDay = (Number(last.databaseBytes) - Number(first.databaseBytes)) / spanDays;
  }
  const daysLeft = limitBytes && perDay && perDay > 0 ? Math.max(0, Math.floor((limitBytes - currentBytes) / perDay)) : null;
  return { points: points.reverse(), perDay, daysLeft };
}

export type SchoolEstimate = {
  schoolId: number;
  name: string;
  status: string;
  students: number;
  attendance: number;
  scans: number;
  photoBytes: number;
  /** Estimated share of the real database size. */
  bytes: number;
};

/**
 * Per-school ESTIMATES (see the top of this file). Returns the schools,
 * the part of the database not linked to any school ("platform"), and the
 * part that is free space / overhead outside the tables.
 */
export async function schoolEstimates(tx: Tx, m: DbMeasure): Promise<{ schools: SchoolEstimate[]; platformBytes: number; otherBytes: number }> {
  const withSchool = await tx.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'school_id'`;
  const sizeOf = new Map(m.tables.map((t) => [t.name, t.bytes]));
  const perSchool = new Map<number, number>();
  const counts = new Map<string, Map<number, number>>();
  let attributed = 0;

  for (const { table_name: t } of withSchool) {
    if (!SAFE_NAME.test(t) || !sizeOf.has(t)) continue;
    const weight = t === "student_photos" ? "coalesce(sum(bytes), 0)" : "count(*)";
    const rows = await tx.$queryRawUnsafe<{ school_id: number | null; n: bigint }[]>(`SELECT school_id, ${weight} AS n FROM "${t}" GROUP BY school_id`);
    const total = rows.reduce((a, r) => a + Number(r.n), 0);
    if (!total) continue;
    const size = sizeOf.get(t)!;
    const byId = new Map<number, number>();
    for (const r of rows) {
      if (r.school_id === null) continue;
      byId.set(r.school_id, Number(r.n));
      const share = (Number(r.n) / total) * size;
      perSchool.set(r.school_id, (perSchool.get(r.school_id) ?? 0) + share);
      attributed += share;
    }
    counts.set(t, byId);
  }
  const schools = await tx.school.findMany({ select: { id: true, name: true, status: true } });
  const tableTotal = m.tables.reduce((a, t) => a + t.bytes, 0);
  const n = (t: string, id: number) => counts.get(t)?.get(id) ?? 0;
  return {
    schools: schools
      .map((s) => ({
        schoolId: s.id,
        name: s.name,
        status: s.status,
        students: n("students", s.id),
        attendance: n("attendance", s.id),
        scans: n("scan_events", s.id),
        photoBytes: n("student_photos", s.id),
        bytes: Math.round(perSchool.get(s.id) ?? 0),
      }))
      .sort((a, b) => b.bytes - a.bytes),
    platformBytes: Math.max(0, Math.round(tableTotal - attributed)),
    otherBytes: Math.max(0, m.databaseBytes - tableTotal),
  };
}
