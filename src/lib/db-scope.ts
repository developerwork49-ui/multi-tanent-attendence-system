import type { Prisma, PrismaClient } from "@/generated/prisma/client";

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
      await tx.$executeRaw`SELECT set_config('app.role', ${role}, true),
                                  set_config('app.school_id', ${schoolId === null ? "" : String(schoolId)}, true),
                                  set_config('app.request_token_hash', ${tokenHash}, true),
                                  set_config('app.card_cnic', ${card?.cnic ?? ""}, true),
                                  set_config('app.card_dob', ${card?.dob ?? ""}, true)`;
      return fn(tx);
    },
    { timeout: options?.timeout ?? 10_000, maxWait: 5_000 },
  );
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
  return runScoped(db, "school_admin", schoolId, fn, options);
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
  return runScoped(db, "counter", schoolId, fn, options);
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
