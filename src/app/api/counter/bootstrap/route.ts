import { counterDb } from "@/lib/db";
import { counterApi, json } from "@/lib/counter-api";
import { getSchedule } from "@/lib/school-settings";
import { todayInZone } from "@/lib/dates";
import { attendanceBlockedMessage, planAccess } from "@/lib/plan-access";

/**
 * Everything the counter needs to work: school, schedule, classes and the
 * student roster (compact). Students of other schools are never visible
 * (Row-Level Security). Inactive students are included so a scanned old
 * card can be explained.
 */
export async function GET(req: Request) {
  const auth = await counterApi(req);
  if ("response" in auth) return auth.response;
  const { user } = auth;
  const data = await counterDb(user, async (tx) => {
    const schoolId = user.school.id;
    const [school, schedule, classes, students, access] = await Promise.all([
      tx.school.findUniqueOrThrow({ where: { id: schoolId }, select: { name: true, timezone: true } }),
      getSchedule(tx, schoolId),
      tx.classGroup.findMany({ where: { schoolId, isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
      tx.student.findMany({
        where: { schoolId },
        orderBy: [{ fullName: "asc" }, { id: "asc" }],
        select: { id: true, fullName: true, studentCode: true, rollNo: true, classGroupId: true, status: true, photoKey: true, qrToken: true },
      }),
      planAccess(tx, schoolId),
    ]);
    return { school, schedule, classes, students, access };
  });
  return json({
    ok: true,
    operator: { id: user.id, name: user.fullName },
    school: { id: user.school.id, ...data.school },
    today: todayInZone(data.school.timezone),
    schedule: data.schedule,
    // Expired subscription: the counter shows why and does not take scans.
    attendanceBlocked: data.access.active ? null : attendanceBlockedMessage(data.access, "counter"),
    classes: data.classes,
    // Compact rows: [id, name, GR No., roll, classId, active, photoKey, qrToken]
    students: data.students.map((s) => [s.id, s.fullName, s.studentCode, s.rollNo, s.classGroupId, s.status === "ACTIVE", s.photoKey, s.qrToken]),
    loadedAt: new Date().toISOString(),
  });
}
