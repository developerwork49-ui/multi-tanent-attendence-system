import { Prisma, type PrismaClient } from "@/generated/prisma/client";

/**
 * Row-Level Security context.
 *
 * The database only shows rows the current "scope" is allowed to see
 * (see prisma/migrations/*_row_level_security). Every database read or
 * write in the app must run inside one of these:
 *
 *   withSchoolScope(db, schoolId, tx => ...)   School Admin: own school only
 *   withPlatformScope(db, tx => ...)           Super Admin: whole platform
 *   withCounterScope(db, schoolId, tx => ...)  Counter operator: read students, manage attendance
 *   withPublicScope(db, tx => ...)             Anonymous website visitors
 *   withStudentCardScope(db, cnic, dob, ...)   Public student card: one student by CNIC + birth date
 *   withSystemScope(db, tx => ...)             Login/session internals ONLY
 *
 * Using the plain client outside a scope returns no rows (fails closed).
 *
 * TWO independent walls keep schools apart:
 *   1. The database (Row-Level Security). app_enter_scope() switches to the
 *      limited role attendance_runtime, so RLS applies even when the login
 *      role could bypass it (Neon's owner role can), and refuses to run if
 *      it still could (see the *_tenant_scope_guard migration).
 *   2. The app (tenantGuard below). School and counter scopes add
 *      "school_id = <the user's school>" to EVERY query they make, and
 *      refuse to write rows for another school.
 *
 * Each scope is one database transaction. The settings are
 * transaction-local, so they disappear at the end and can never leak into
 * another request that reuses the same pooled connection.
 *
 * This file has no Next.js imports, so command-line scripts can use it.
 */

export type Tx = Prisma.TransactionClient;
type Role = "school_admin" | "super_admin" | "system" | "public" | "counter" | "student_card";

type ScopeOptions = {
  /** Max run time in ms (default 10 s). Raise for big jobs like imports. */
  timeout?: number;
};

type PublicScopeOptions = ScopeOptions & {
  /**
   * SHA-256 hash of a private request status-link token. The database
   * then lets this public request read back that one request only.
   */
  requestTokenHash?: string;
  /** Student card scope: CNIC (12345-1234567-1) and date of birth (YYYY-MM-DD). */
  card?: { cnic: string; dob: string };
};

async function runScoped<T>(
  db: PrismaClient,
  role: Role,
  schoolId: number | null,
  fn: (tx: Tx) => Promise<T>,
  options?: PublicScopeOptions,
): Promise<T> {
  const tokenHash = options?.requestTokenHash ?? "";
  if (tokenHash && !/^[0-9a-f]{64}$/.test(tokenHash)) throw new Error("runScoped: invalid token hash");
  const card = options?.card;
  if (card && (!/^\d{5}-\d{7}-\d$/.test(card.cnic) || !/^\d{4}-\d{2}-\d{2}$/.test(card.dob))) throw new Error("runScoped: invalid card lookup");
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT app_enter_scope(${role}, ${schoolId === null ? "" : String(schoolId)}, ${tokenHash}, ${card?.cnic ?? ""}, ${card?.dob ?? ""})`;
      return fn(tx);
    },
    { timeout: options?.timeout ?? 10_000, maxWait: 5_000 },
  );
}

// ---------------------------------------------------------------------
//  Wall 2: the app adds the school filter to every query itself.
// ---------------------------------------------------------------------

/** Models whose rows belong to one school, and the column that names it. */
const TENANT_COLUMN: Partial<Record<Prisma.ModelName, "schoolId" | "id">> = {
  School: "id",
  User: "schoolId",
  Subscription: "schoolId",
  Payment: "schoolId",
  ClassGroup: "schoolId",
  Student: "schoolId",
  StudentPhoto: "schoolId",
  AttendanceMonth: "schoolId",
  AttendanceDay: "schoolId",
  CounterDevice: "schoolId",
  ScanEvent: "schoolId",
  AuditLog: "schoolId",
  NotificationRead: "schoolId",
  SubscriptionRequest: "schoolId",
  PaymentSubmission: "schoolId",
  SchoolSettings: "schoolId",
};
/* Not school data (no filter): Plan (the public price list), PlatformSettings,
   Session, ContactMessage, EmailOutbox, DbSizeSnapshot, CardLookup - Row-Level
   Security still decides what a school may see there. Notification: a school
   sees its own messages and messages sent to every school (school_id NULL). */

const WHERE_OPS = new Set([
  "findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany",
  "count", "aggregate", "groupBy",
  "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany",
]);
const CREATE_OPS = new Set(["create", "createMany", "createManyAndReturn", "upsert"]);

export class TenantGuardError extends Error {}

type Args = Record<string, unknown>;

/** where AND <this school>. Kept as an extra AND, so a unique where (id = 5) still needs both. */
function scopeWhere(where: unknown, filter: Args): Args {
  const w = (where ?? {}) as Args;
  const and = w.AND === undefined ? [] : Array.isArray(w.AND) ? w.AND : [w.AND];
  return { ...w, AND: [...and, filter] };
}

/** Every row a school-scoped query creates must belong to that school. */
function checkCreate(model: string, column: "schoolId" | "id", data: unknown, schoolId: number) {
  for (const row of (Array.isArray(data) ? data : [data]) as Args[]) {
    if (column === "id") throw new TenantGuardError(`tenant guard: a school may not create ${model} rows`);
    if (row?.schoolId !== schoolId) throw new TenantGuardError(`tenant guard: ${model} row for school ${String(row?.schoolId)} refused in school ${schoolId}`);
  }
}

function tenantGuard(schoolId: number) {
  return Prisma.defineExtension({
    name: "tenant-guard",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const column = TENANT_COLUMN[model as Prisma.ModelName];
          const filter: Args | null = column ? { [column]: schoolId } : model === "Notification" ? { OR: [{ schoolId: null }, { schoolId }] } : null;
          if (!filter) return query(args);
          const a = { ...((args ?? {}) as Args) };
          if (WHERE_OPS.has(operation)) a.where = scopeWhere(a.where, filter);
          if (CREATE_OPS.has(operation)) {
            if (model === "Notification") throw new TenantGuardError("tenant guard: a school may not create notifications");
            checkCreate(model, column!, operation === "upsert" ? a.create : a.data, schoolId);
          }
          // An update may never move a row to another school.
          const changes = (operation === "upsert" ? a.update : operation.startsWith("update") ? a.data : undefined) as Args | undefined;
          if (changes && column === "schoolId" && changes.schoolId !== undefined && changes.schoolId !== schoolId) {
            throw new TenantGuardError(`tenant guard: ${model} may not move to school ${String(changes.schoolId)}`);
          }
          return query(a as typeof args);
        },
      },
    },
  });
}

/** One guarded client per school (cheap wrappers sharing the same connection pool). */
const guardedClients = new WeakMap<PrismaClient, Map<number, PrismaClient>>();

function guarded(db: PrismaClient, schoolId: number): PrismaClient {
  let bySchool = guardedClients.get(db);
  if (!bySchool) guardedClients.set(db, (bySchool = new Map()));
  let client = bySchool.get(schoolId);
  if (!client) {
    // Query extensions don't change result types, so the extended client is used as a PrismaClient.
    client = db.$extends(tenantGuard(schoolId)) as unknown as PrismaClient;
    bySchool.set(schoolId, client);
  }
  return client;
}

export function withSchoolScope<T>(
  db: PrismaClient,
  schoolId: number,
  fn: (tx: Tx) => Promise<T>,
  options?: ScopeOptions,
): Promise<T> {
  if (!Number.isSafeInteger(schoolId) || schoolId <= 0) {
    throw new Error("withSchoolScope: invalid school id");
  }
  return runScoped(guarded(db, schoolId), "school_admin", schoolId, fn, options);
}

export function withPlatformScope<T>(
  db: PrismaClient,
  fn: (tx: Tx) => Promise<T>,
  options?: ScopeOptions,
): Promise<T> {
  return runScoped(db, "super_admin", null, fn, options);
}

/**
 * Counter operator of one school: may read that school's students, classes
 * and settings and manage its attendance - never change student records.
 */
export function withCounterScope<T>(
  db: PrismaClient,
  schoolId: number,
  fn: (tx: Tx) => Promise<T>,
  options?: ScopeOptions,
): Promise<T> {
  if (!Number.isSafeInteger(schoolId) || schoolId <= 0) {
    throw new Error("withCounterScope: invalid school id");
  }
  return runScoped(guarded(db, schoolId), "counter", schoolId, fn, options);
}

/**
 * Anonymous visitors of the public website. The database lets this scope
 * read active plans, add a new-school request (and read back only the one
 * whose status token it presents) and add a contact message. Nothing else.
 */
export function withPublicScope<T>(
  db: PrismaClient,
  fn: (tx: Tx) => Promise<T>,
  options?: PublicScopeOptions,
): Promise<T> {
  return runScoped(db, "public", null, fn, options);
}

/**
 * Public student card page: the database shows only the active student
 * whose CNIC AND date of birth both match, with their class and school.
 * Read-only.
 */
export function withStudentCardScope<T>(db: PrismaClient, cnic: string, dob: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return runScoped(db, "student_card", null, fn, { card: { cnic, dob } });
}

/**
 * Unrestricted access for internal plumbing that runs BEFORE we know who
 * the user is (login, session checks, audit writes, CLI scripts).
 * Never use it for anything a user asked to see or change.
 */
export function withSystemScope<T>(
  db: PrismaClient,
  fn: (tx: Tx) => Promise<T>,
  options?: ScopeOptions,
): Promise<T> {
  return runScoped(db, "system", null, fn, options);
}
