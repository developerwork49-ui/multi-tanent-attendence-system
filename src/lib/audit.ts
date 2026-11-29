import "server-only";
import { systemDb, type Tx } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

export type AuditEntry = {
  /** e.g. "auth.login", "auth.login_failed", "school.deactivate" */
  action: string;
  schoolId?: number | null;
  actorUserId?: number | null;
  entityType?: string;
  entityId?: string | number;
  /** Small extra details. NEVER include passwords, tokens or secrets. */
  details?: Prisma.InputJsonValue;
  ipAddress?: string | null;
};

/**
 * Writes an audit log entry. A failure here is logged but never breaks
 * the user's action (the main operation matters more than its log).
 */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  try {
    await systemDb((tx) => insertAudit(tx, entry));
  } catch (error) {
    console.error("Audit log write failed", entry.action, error);
  }
}

/**
 * Writes an audit entry INSIDE an existing scoped transaction, so the
 * entry is saved only if the main change is saved too (all-or-nothing).
 * Within a school scope, the database only accepts entries for that school.
 */
export async function insertAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  // createMany = plain INSERT without RETURNING, so roles that may add but
  // never read audit entries (counter logins) can still write them.
  await tx.auditLog.createMany({
    data: {
      action: entry.action,
      schoolId: entry.schoolId ?? null,
      actorUserId: entry.actorUserId ?? null,
      entityType: entry.entityType,
      entityId:
        entry.entityId === undefined ? undefined : String(entry.entityId),
      details: entry.details,
      ipAddress: entry.ipAddress ?? null,
    },
  });
}
