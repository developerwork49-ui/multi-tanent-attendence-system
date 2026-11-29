"use server";

import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { tokenFromScan } from "@/lib/students";
import { markArrival } from "@/lib/attendance-marking";
import type { ScanResult } from "./types";

/**
 * Marks a student present from a scanned QR code (School Admin scanner).
 * The card is looked up inside the School Admin's own school only (a card
 * from another school is "unknown"); the school's attendance window and
 * the one-per-day rule apply (see lib/attendance-marking).
 */
export async function scanQr(raw: string): Promise<ScanResult> {
  const user = await requireSchoolAdmin();
  if (typeof raw !== "string" || raw.length > 200) return { kind: "invalid" };
  const token = tokenFromScan(raw);
  if (!token) return { kind: "invalid" };
  return schoolDb(user, (tx) =>
    markArrival(tx, { schoolId: user.school.id, timezone: user.school.timezone, by: { qrToken: token }, source: "QR_SCAN", markedById: null }),
  );
}
