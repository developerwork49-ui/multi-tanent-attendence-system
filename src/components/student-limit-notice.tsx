import Link from "next/link";
import type { StudentCapacity } from "@/lib/student-limit";
import { Alert, linkClass } from "@/components/ui";

/** Warning when the plan's student limit is nearly or fully used, or the subscription is not active. Shows nothing otherwise. */
export function StudentLimitNotice({ capacity }: { capacity: StudentCapacity }) {
  // No current subscription: the banner at the top of every page already explains it.
  if (capacity.level === "expired") return null;
  if (capacity.limit === null || (capacity.level !== "full" && capacity.level !== "warning")) return null;
  const upgrade = (
    <Link href="/school/plan" className={linkClass}>
      Upgrade your plan
    </Link>
  );
  if (capacity.level === "full") {
    return (
      <Alert tone="error" title="Plan limit reached">
        Plan limit reached. Please upgrade to add more students. Your plan allows {capacity.limit.toLocaleString("en-US")} active students and you have{" "}
        {capacity.active.toLocaleString("en-US")}: deactivate students who have left or {upgrade}.
      </Alert>
    );
  }
  return (
    <Alert tone="warning" title="Almost at your student limit">
      {capacity.active.toLocaleString("en-US")} of {capacity.limit.toLocaleString("en-US")} active students. Only {capacity.remaining!.toLocaleString("en-US")} more can be
      added. {upgrade} for more room.
    </Alert>
  );
}
