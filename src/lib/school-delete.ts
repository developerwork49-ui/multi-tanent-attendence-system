import type { Tx } from "@/lib/db-scope";
import { countSchoolMarks } from "@/lib/attendance-store";

/*
 * Permanently deletes ONE school and everything that belongs to it, in an
 * order the foreign keys accept. Run it inside a single platform-scope
 * transaction: if any step fails, nothing is deleted.
 *
 * The platform audit log is kept: the school's old entries stay, detached
 * (school_id becomes NULL by the foreign key), and the caller records the
 * deletion itself. No Next.js imports, so scripts and tests can use it.
 */

export type DeletedCounts = {
  students: number;
  attendance: number;
  classes: number;
  logins: number;
  subscriptions: number;
  payments: number;
  photos: number;
};

export async function deleteSchoolData(tx: Tx, schoolId: number): Promise<DeletedCounts> {
  const bySchool = { schoolId };
  const requestIds = (await tx.subscriptionRequest.findMany({ where: bySchool, select: { id: true } })).map((r) => r.id);

  // Attendance and the counter.
  await tx.attendanceDay.deleteMany({ where: bySchool });
  await tx.scanEvent.deleteMany({ where: bySchool });
  await tx.counterDevice.deleteMany({ where: bySchool });
  await tx.notificationRead.deleteMany({ where: bySchool });
  // Counted as marks (days), not as the monthly rows that hold them.
  const attendance = await countSchoolMarks(tx, schoolId);
  await tx.attendanceMonth.deleteMany({ where: bySchool });

  // Students and classes.
  const photos = await tx.studentPhoto.deleteMany({ where: bySchool });
  const students = await tx.student.deleteMany({ where: bySchool });
  await tx.schoolSettings.deleteMany({ where: bySchool });
  const classes = await tx.classGroup.deleteMany({ where: bySchool });

  // Billing: payment proofs and emails first, then requests, payments, subscriptions.
  await tx.paymentSubmission.deleteMany({ where: { OR: [bySchool, { requestId: { in: requestIds } }] } });
  await tx.emailOutbox.deleteMany({ where: { requestId: { in: requestIds } } });
  await tx.subscriptionRequest.deleteMany({ where: { id: { in: requestIds } } });
  const payments = await tx.payment.deleteMany({ where: bySchool });
  const subscriptions = await tx.subscription.deleteMany({ where: bySchool });

  // Messages sent to this school, its logins (their sessions go with them), the school.
  await tx.notification.deleteMany({ where: bySchool });
  const logins = await tx.user.deleteMany({ where: bySchool });
  await tx.school.delete({ where: { id: schoolId } });

  return {
    students: students.count,
    attendance,
    classes: classes.count,
    logins: logins.count,
    subscriptions: subscriptions.count,
    payments: payments.count,
    photos: photos.count,
  };
}
