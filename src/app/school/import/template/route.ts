import writeXlsxFile from "write-excel-file/node";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { TEMPLATE_EXAMPLES, TEMPLATE_HEADERS } from "@/lib/import";

/** Downloads the import template: /school/import/template?format=xlsx (default) or csv. */
export async function GET(req: Request) {
  const user = await requireSchoolAdmin();
  const format = new URL(req.url).searchParams.get("format") === "csv" ? "csv" : "xlsx";

  if (format === "csv") {
    const lines = [TEMPLATE_HEADERS, ...TEMPLATE_EXAMPLES].map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(","));
    // BOM so Excel opens UTF-8 names (e.g. Urdu, accents) correctly.
    return new Response(`﻿${lines.join("\r\n")}\r\n`, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="students-template.csv"',
        "Cache-Control": "no-store",
      },
    });
  }

  const classes = await schoolDb(user, (tx) =>
    tx.classGroup.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { name: true } }),
  );
  const head = TEMPLATE_HEADERS.map((h) => ({ value: h, fontWeight: "bold" as const, backgroundColor: "#E2E8F0" }));
  const buffer = await writeXlsxFile([
    {
      sheet: "Students",
      data: [head, ...TEMPLATE_EXAMPLES.map((r) => r.map((v) => ({ value: v, type: String })))],
      columns: [{ width: 14 }, { width: 30 }, { width: 18 }, { width: 14 }, { width: 16 }, { width: 10 }, { width: 10 }, { width: 28 }, { width: 18 }],
      stickyRowsCount: 1,
    },
    {
      sheet: "How to fill",
      data: [
        [{ value: "How to fill this file", fontWeight: "bold" as const }],
        ["1. Keep the first row (column names) of the Students sheet as it is."],
        ["2. One student per row. Replace the two example rows with your students."],
        ["3. GR No: required, unique in your school (General Register / admission number)."],
        ["4. Full Name: required."],
        ["   CNIC / B-Form: required, 13 digits (e.g. 35202-1234567-2), unique in your school."],
        ["   Date of Birth: optional (e.g. 2014-05-03 or 03/05/2014). Needed for the student's self-service ID card."],
        ["5. Class and Section: optional (e.g. Grade 5 and A). New classes can be created during import."],
        ["   You can also write the full name in the Class column, e.g. Grade 5 - A, and leave Section empty."],
        ["6. Roll No: optional, unique within a class section. Guardian Name and Guardian Phone: optional."],
        [""],
        [{ value: "Your current classes", fontWeight: "bold" as const }],
        ...(classes.length ? classes.map((c) => [c.name]) : [["(none yet)"]]),
      ],
      columns: [{ width: 80 }],
    },
  ]).toBuffer();

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="students-template.xlsx"',
      "Cache-Control": "no-store",
    },
  });
}
