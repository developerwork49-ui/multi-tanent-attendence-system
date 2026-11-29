import "server-only";
import { readSheet } from "read-excel-file/node";
import {
  cnic as cnicSchema,
  className as classNameSchema,
  guardianPhone as phoneSchema,
  rollNo as rollSchema,
  studentCode as codeSchema,
  studentName as nameSchema,
} from "@/lib/validation/student";

/*
 * Student import: reads an Excel (.xlsx) or CSV file into rows and checks
 * every row. Nothing here touches the database; the action compares the
 * checked rows with existing students and saves them.
 */

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;

export type ParsedRow = {
  /** Row number as the user sees it in Excel (header = row 1). */
  line: number;
  studentCode: string;
  fullName: string;
  /** Full class name, e.g. "Grade 5 - A" (Class + Section columns combined). */
  className: string | null;
  rollNo: string | null;
  guardianName: string | null;
  guardianPhone: string | null;
  /** Required: 12345-1234567-1. */
  cnic: string | null;
  /** Optional: YYYY-MM-DD. */
  dateOfBirth: string | null;
  errors: string[];
};

export class ImportFileError extends Error {}

type Column = "studentCode" | "fullName" | "cnic" | "className" | "section" | "rollNo" | "guardianName" | "guardianPhone" | "dateOfBirth";

/** Accepted header names (compared lowercase, without spaces/punctuation). */
const HEADERS: Record<Column, string[]> = {
  studentCode: ["grno", "grnumber", "grnum", "gr", "generalregisterno", "studentid", "studentcode", "id", "admissionno", "admissionnumber", "regno", "registrationno", "code"],
  fullName: ["fullname", "name", "studentname", "studentfullname"],
  cnic: ["cnic", "cnicbform", "cnicbformno", "cnicno", "cnicnumber", "bform", "bformno", "bformnumber", "cnicorbform", "nic", "nicno"],
  dateOfBirth: ["dateofbirth", "dob", "birthdate", "birthday", "dateofbirthddmmyyyy", "dateofbirthyyyymmdd"],
  className: ["class", "classname", "classsection", "grade", "group"],
  section: ["section", "sec"],
  rollNo: ["rollno", "rollnumber", "roll"],
  guardianName: ["guardianname", "fathername", "parentname", "guardian", "father"],
  guardianPhone: ["guardianphone", "parentphone", "fatherphone", "guardianmobile", "phone", "mobile", "contact"],
};

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(v);
  return String(v).replace(/ /g, " ").trim();
}

/** "2014-05-03", "03/05/2014" or "3-5-2014" (day first) -> "2014-05-03"; null if not a real date. */
export function parseDate(raw: string): string | null {
  const v = raw.trim();
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  if (r) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d || y < 1950 || y > 2100) return null;
  return dt.toISOString().slice(0, 10);
}

/** Minimal RFC 4180 CSV reader: quotes, "" escapes, CRLF, and , ; or tab as separator. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const);
  const delim = counts.sort((a, b) => b[1] - a[1])[0][0];

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Reads the uploaded file into raw rows of text. */
export async function readTable(file: File): Promise<string[][]> {
  if (file.size === 0) throw new ImportFileError("The file is empty.");
  if (file.size > MAX_IMPORT_BYTES) throw new ImportFileError("The file is too large (max 2 MB). Split it into smaller files.");
  const name = file.name.toLowerCase();
  const buf = Buffer.from(await file.arrayBuffer());

  if (name.endsWith(".csv") || name.endsWith(".txt")) {
    return parseCsv(buf.toString("utf8"));
  }
  // .xlsx files are ZIP archives ("PK" signature).
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    try {
      const data = await readSheet(buf);
      return data.map((r) => r.map(cellText));
    } catch {
      throw new ImportFileError("This Excel file could not be read. Save it as .xlsx (Excel Workbook) or CSV and try again.");
    }
  }
  if (name.endsWith(".xls")) {
    throw new ImportFileError("Old .xls files are not supported. In Excel choose File → Save As → Excel Workbook (.xlsx).");
  }
  throw new ImportFileError("Upload an Excel (.xlsx) or CSV file.");
}

/** Finds the header row, maps columns and checks every data row. */
export function checkRows(table: string[][]): { rows: ParsedRow[]; hasClassColumn: boolean } {
  const headerIndex = table.findIndex((r) => r.some((c) => cellText(c) !== ""));
  if (headerIndex === -1) throw new ImportFileError("The file has no rows.");
  const header = table[headerIndex].map((h) => norm(cellText(h)));

  const col = {} as Record<Column, number>;
  for (const key of Object.keys(HEADERS) as Column[]) {
    col[key] = header.findIndex((h) => HEADERS[key].includes(h));
  }
  const missing = [col.studentCode === -1 && "GR No", col.fullName === -1 && "Full Name", col.cnic === -1 && "CNIC / B-Form"].filter(Boolean);
  if (missing.length) {
    throw new ImportFileError(
      `Column${missing.length > 1 ? "s" : ""} not found: ${missing.join(", ")}. The first row must contain the column names from the template (GR No, Full Name, CNIC / B-Form, Class, Section…). Download the new template.`,
    );
  }
  // A file with only a "Section" column (no Class column) uses it as the class name.
  if (col.className === -1 && col.section !== -1) {
    col.className = col.section;
    col.section = -1;
  }

  const rows: ParsedRow[] = [];
  for (let i = headerIndex + 1; i < table.length; i++) {
    const r = table[i];
    const raw = (c: number) => (c >= 0 ? cellText(r[c]) : "");
    const codeRaw = raw(col.studentCode);
    const nameRaw = raw(col.fullName);
    const sectionRaw = raw(col.section);
    const classRaw = raw(col.className) && sectionRaw ? `${raw(col.className)} - ${sectionRaw}` : raw(col.className);
    if (!codeRaw && !nameRaw && !classRaw) continue; // blank line
    if (rows.length >= MAX_IMPORT_ROWS) {
      throw new ImportFileError(`Too many rows (max ${MAX_IMPORT_ROWS.toLocaleString("en-US")} per file). Split the file.`);
    }

    const errors: string[] = [];
    const code = codeSchema.safeParse(codeRaw);
    const fullName = nameSchema.safeParse(nameRaw);
    const cls = classRaw ? classNameSchema.safeParse(classRaw) : null;
    const roll = rollSchema.safeParse(raw(col.rollNo));
    const gName = raw(col.guardianName).replace(/\s+/g, " ").slice(0, 200) || null;
    const gPhone = phoneSchema.safeParse(raw(col.guardianPhone));
    const cnic = cnicSchema.safeParse(raw(col.cnic));
    const dobRaw = raw(col.dateOfBirth);
    const dob = dobRaw ? parseDate(dobRaw) : null;
    if (!code.success) errors.push(`GR No: ${code.error.issues[0].message}`);
    if (!fullName.success) errors.push(`Name: ${fullName.error.issues[0].message}`);
    if (cls && !cls.success) errors.push(`Class: ${cls.error.issues[0].message}`);
    if (!roll.success) errors.push(`Roll No: ${roll.error.issues[0].message}`);
    if (!gPhone.success) errors.push(`Guardian Phone: ${gPhone.error.issues[0].message}`);
    if (!cnic.success) errors.push(`CNIC / B-Form: ${cnic.error.issues[0].message}`);
    if (dobRaw && !dob) errors.push("Date of Birth: use a date like 2014-05-03 or 03/05/2014.");
    if (roll.success && roll.data && !classRaw) errors.push("Roll No needs a Class.");
    rows.push({
      line: i + 1,
      studentCode: code.success ? code.data : codeRaw,
      fullName: fullName.success ? fullName.data : nameRaw,
      className: cls?.success ? cls.data : classRaw || null,
      rollNo: roll.success ? roll.data : null,
      guardianName: gName,
      guardianPhone: gPhone.success ? gPhone.data : null,
      cnic: cnic.success ? cnic.data : null,
      dateOfBirth: dob,
      errors,
    });
  }
  if (rows.length === 0) throw new ImportFileError("The file has column names but no students below them.");

  // The same roll number twice in one class: flag every copy.
  const rolls = new Map<string, number[]>();
  for (const r of rows) {
    if (!r.rollNo || !r.className) continue;
    const k = `${r.className.toLowerCase()}|${r.rollNo.toLowerCase()}`;
    rolls.set(k, [...(rolls.get(k) ?? []), r.line]);
  }
  for (const r of rows) {
    if (!r.rollNo || !r.className) continue;
    const lines = rolls.get(`${r.className.toLowerCase()}|${r.rollNo.toLowerCase()}`);
    if (lines && lines.length > 1) r.errors.push(`Roll No ${r.rollNo} appears more than once in ${r.className} (rows ${lines.join(", ")}).`);
  }

  // The same CNIC twice in the file: flag every copy.
  const cnics = new Map<string, number[]>();
  for (const r of rows) if (r.cnic) cnics.set(r.cnic, [...(cnics.get(r.cnic) ?? []), r.line]);
  for (const r of rows) {
    const lines = r.cnic ? cnics.get(r.cnic) : undefined;
    if (lines && lines.length > 1) r.errors.push(`CNIC ${r.cnic} appears more than once in the file (rows ${lines.join(", ")}).`);
  }

  // The same GR number twice in the file: flag every copy.
  const seen = new Map<string, number[]>();
  for (const r of rows) {
    if (!r.studentCode) continue;
    const k = r.studentCode.toLowerCase();
    seen.set(k, [...(seen.get(k) ?? []), r.line]);
  }
  for (const r of rows) {
    const lines = seen.get(r.studentCode.toLowerCase());
    if (lines && lines.length > 1) {
      r.errors.push(`GR No appears more than once in the file (rows ${lines.join(", ")}).`);
    }
  }
  return { rows, hasClassColumn: col.className !== -1 };
}

/** Column headers and example rows for the template. */
export const TEMPLATE_HEADERS = ["GR No", "Full Name", "CNIC / B-Form", "Date of Birth", "Class", "Section", "Roll No", "Guardian Name", "Guardian Phone"] as const;
export const TEMPLATE_EXAMPLES = [
  ["1001", "Ayesha Khan", "35202-1234567-2", "2014-05-03", "Grade 5", "A", "1", "Imran Khan", "0300 1234567"],
  ["1002", "Muhammad Ali", "35202-7654321-1", "2014-09-21", "Grade 5", "B", "1", "Ali Raza", ""],
];
