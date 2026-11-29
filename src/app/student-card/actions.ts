"use server";

import { createHash } from "node:crypto";
import { studentCardDb, systemDb } from "@/lib/db";
import { getClientIp } from "@/lib/auth/session";
import { dateOnlyToDb, todayInZone } from "@/lib/dates";
import { normalizeCnic } from "@/lib/validation/student";
import { qrPayload } from "@/lib/students";

/*
 * Public student card lookup (/student-card). A student proves who they
 * are with their CNIC / B-Form number AND date of birth; the database then
 * shows only that one active student (see the student_card scope). Only
 * what is printed on the card (front and back) is returned: name, class,
 * roll no., school, father / guardian name, CNIC, guardian phone and the
 * attendance QR code (the same code as on the school's printed card) -
 * never database ids. Nothing is saved except a hashed attempt log for
 * rate limiting.
 */

export type CardData = {
  fullName: string;
  className: string | null;
  rollNo: string | null;
  schoolName: string;
  /** Text of the attendance QR code ("ATT1:<token>"). */
  qr: string;
  /** Back of the card. */
  guardianName: string | null;
  guardianPhone: string | null;
  cnic: string;
};
export type CardLookupState = { error?: string; cards?: CardData[] } | undefined;

/** Lookups per network per hour, and failed tries per CNIC per hour (stops guessing birth dates). */
const PER_IP_PER_HOUR = 15;
const FAILED_PER_CNIC_PER_HOUR = 5;
const NOT_FOUND = "No student found with this CNIC / B-Form number and date of birth. Check both, or ask your school office.";

const hash = (v: string) => createHash("sha256").update(`student-card|${v}`).digest("hex");

export async function lookupCard(_prev: CardLookupState, formData: FormData): Promise<CardLookupState> {
  const cnic = normalizeCnic(String(formData.get("cnic") ?? ""));
  const dob = String(formData.get("dob") ?? "").trim();
  if (!cnic) return { error: "Enter your CNIC / B-Form number: 13 digits, like 12345-1234567-1." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || dob < "1950-01-01" || dob > todayInZone("UTC")) return { error: "Enter your date of birth." };

  const ipHash = hash((await getClientIp()) ?? "unknown");
  const cnicHash = hash(cnic);
  const since = new Date(Date.now() - 3600_000);
  const [byIp, failedForCnic] = await systemDb((tx) =>
    Promise.all([
      tx.cardLookup.count({ where: { ipHash, createdAt: { gte: since } } }),
      tx.cardLookup.count({ where: { cnicHash, found: false, createdAt: { gte: since } } }),
    ]),
  );
  if (byIp >= PER_IP_PER_HOUR || failedForCnic >= FAILED_PER_CNIC_PER_HOUR) {
    return { error: "Too many tries. Please wait an hour and try again, or ask your school office." };
  }

  const rows = await studentCardDb(cnic, dob, (tx) =>
    tx.student.findMany({
      where: { cnic, dateOfBirth: dateOnlyToDb(dob), status: "ACTIVE", school: { status: "ACTIVE" } },
      orderBy: { createdAt: "desc" },
      take: 3,
      select: {
        fullName: true,
        rollNo: true,
        qrToken: true,
        guardianName: true,
        guardianPhone: true,
        classGroup: { select: { name: true } },
        school: { select: { name: true } },
      },
    }),
  );

  // Bookkeeping: hashed attempt log; old entries are removed on the way.
  await systemDb(async (tx) => {
    await tx.cardLookup.create({ data: { ipHash, cnicHash, found: rows.length > 0 } });
    await tx.cardLookup.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 2 * 86400_000) } } });
  }).catch((e) => console.error("card lookup log failed", e));

  if (!rows.length) return { error: NOT_FOUND };
  return {
    cards: rows.map((r) => ({
      fullName: r.fullName,
      className: r.classGroup?.name ?? null,
      rollNo: r.rollNo,
      schoolName: r.school.name,
      qr: qrPayload(r.qrToken),
      guardianName: r.guardianName,
      guardianPhone: r.guardianPhone,
      cnic,
    })),
  };
}
