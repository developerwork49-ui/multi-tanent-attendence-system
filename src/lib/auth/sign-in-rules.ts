/**
 * Why a user who typed the RIGHT password may still not sign in. Only two
 * things block it: the account is switched off, or (for school users) the
 * school is switched off by the Super Admin. An expired subscription is
 * deliberately NOT a reason: the School Admin must still be able to sign
 * in, view and download data, and renew (adding students and attendance
 * are blocked elsewhere, see plan-access.ts).
 */
export type SignInBlock = "user_inactive" | "school_inactive" | null;

export function signInBlock(user: { role: string; isActive: boolean; school: { status: string } | null }): SignInBlock {
  if (!user.isActive) return "user_inactive";
  if (user.role !== "SUPER_ADMIN" && user.school?.status !== "ACTIVE") return "school_inactive";
  return null;
}
