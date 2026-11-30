/**
 * READ-ONLY check that schools cannot see each other's data, run against a
 * real database (e.g. production on Neon):
 *
 *   npm run verify:isolation
 *   DATABASE_URL="postgresql://..." npm run verify:isolation
 *
 * For every school it opens the app's own School Admin and Counter scopes
 * (the same code path the website uses: app_enter_scope + the tenant
 * guard) and counts what is visible:
 *
 *   - with plain SQL (NOT filtered by the app), so only the database wall
 *     (Row-Level Security under the limited role) can hide other schools;
 *   - with the app's Prisma client (both walls).
 *
 * Nothing is written. Exits with code 1 if any school can see another
 * school's rows, or if the running role could bypass Row-Level Security.
 */
import "dotenv/config";
import { PrismaClient } from "../src/generated/prisma/client";
import { createDbAdapter } from "../src/lib/db-adapter";
import { withCounterScope, withPlatformScope, withSchoolScope, type Tx } from "../src/lib/db-scope";

const TABLES = ["students", "attendance_months", "class_groups", "users", "subscriptions", "student_photos", "attendance_days", "scan_events"] as const;

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const db = new PrismaClient({ adapter: createDbAdapter(url) });
  let failures = 0;
  const fail = (msg: string) => {
    failures++;
    console.log(`  FAIL  ${msg}`);
  };

  try {
    // The truth, as the Super Admin sees it.
    const truth = await withPlatformScope(db, async (tx) => {
      const schools = await tx.school.findMany({ orderBy: { id: "asc" }, select: { id: true, name: true } });
      const counts = new Map<string, number>();
      for (const t of TABLES) {
        const rows = await tx.$queryRawUnsafe<{ s: number; n: bigint }[]>(`SELECT school_id AS s, count(*)::bigint AS n FROM "${t}" WHERE school_id IS NOT NULL GROUP BY school_id`);
        for (const r of rows) counts.set(`${t}:${r.s}`, Number(r.n));
      }
      return { schools, counts };
    });
    const own = (t: string, id: number) => truth.counts.get(`${t}:${id}`) ?? 0;
    console.log(`Schools: ${truth.schools.length}`);

    const check = async (label: string, schoolId: number, tx: Tx) => {
      const [role] = await tx.$queryRaw<{ name: string; bypass: boolean }[]>`
        SELECT current_user AS name, (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = current_user) AS bypass`;
      if (role.bypass) fail(`${label}: runs as ${role.name}, which BYPASSES Row-Level Security`);
      const parts: string[] = [`role ${role.name}`];
      for (const t of TABLES) {
        // Plain SQL, no school filter: only the database can hide other schools here.
        const [r] = await tx.$queryRawUnsafe<{ total: bigint; foreign: bigint }[]>(
          `SELECT count(*)::bigint AS total, count(*) FILTER (WHERE school_id IS DISTINCT FROM $1)::bigint AS foreign FROM "${t}"`,
          schoolId,
        );
        if (Number(r.foreign) > 0) fail(`${label}: sees ${r.foreign} row(s) of OTHER schools in ${t}`);
        parts.push(`${t} ${r.total}`);
      }
      // The app's own client (both walls).
      const students = await tx.student.findMany({ select: { schoolId: true } });
      if (students.some((s) => s.schoolId !== schoolId)) fail(`${label}: app query returned another school's students`);
      if (students.length !== own("students", schoolId)) fail(`${label}: app sees ${students.length} students, school has ${own("students", schoolId)}`);
      return parts.join(", ");
    };

    for (const s of truth.schools) {
      console.log(`\n#${s.id} ${s.name}: ${own("students", s.id)} students, ${own("attendance_months", s.id)} attendance month rows`);
      console.log(`  School Admin scope: ${await withSchoolScope(db, s.id, (tx) => check(`school ${s.id} admin`, s.id, tx))}`);
      console.log(`  Counter scope:      ${await withCounterScope(db, s.id, (tx) => check(`school ${s.id} counter`, s.id, tx))}`);
    }
  } finally {
    await db.$disconnect();
  }
  console.log(failures ? `\n${failures} PROBLEM(S) FOUND` : "\nPASS: every school sees only its own data.");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
