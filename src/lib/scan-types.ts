/** Counter logins may correct the register for this many past days (older: School Admin only). */
export const COUNTER_EDIT_DAYS = 7;

/** Result of marking a student present from a card scan or the counter (safe for the browser). */

export type ScannedStudent = {
  id: number;
  fullName: string;
  studentCode: string;
  photoKey: string | null;
  className: string | null;
};

export type ScanResult =
  | { kind: "ok"; student: ScannedStudent; time: string }
  | { kind: "duplicate"; student: ScannedStudent; time: string }
  | { kind: "inactive"; student: ScannedStudent }
  | { kind: "unknown" }
  | { kind: "invalid" }
  /** Outside the school's attendance window (see School settings). */
  | { kind: "early"; message: string }
  | { kind: "closed"; message: string }
  | { kind: "dayoff"; message: string }
  /** A late-synced offline scan older than a manual "absent" made afterwards: the staff decision stands. */
  | { kind: "conflict"; student: ScannedStudent; message: string }
  /** An offline scan too old to count (see counter sync). */
  | { kind: "expired"; message: string }
  /** The school's subscription is not active: attendance can't be marked. */
  | { kind: "suspended"; message: string };
