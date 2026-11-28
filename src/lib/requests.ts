import { createHash, randomBytes } from "node:crypto";
import type { RequestStatus, RequestType } from "@/generated/prisma/client";
import type { Tone } from "@/components/ui";

/*
 * Plan requests (new schools from the website, upgrades from schools).
 *
 * The customer follows their request through a private status link
 * /request/status/<token>. Only the SHA-256 hash of the token is stored,
 * and the database lets the public website read a request only when it
 * presents the matching token.
 */

/** Days after activation during which the status link can set the first password. */
export const SETUP_DAYS = 30;

/** True once the window for choosing the first password has passed. */
export function setupExpired(activatedAt: Date, now = new Date()): boolean {
  return now.getTime() - activatedAt.getTime() > SETUP_DAYS * 86_400_000;
}

/** A new random status-link token and the hash stored in the database. */
export function newStatusToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashStatusToken(token) };
}

export function hashStatusToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** True for strings that could be a token we issued (43 base64url characters). */
export function isStatusToken(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
}

/** Human-friendly reference shown to customers and admins, e.g. "REQ-00042". */
export function requestRef(id: number): string {
  return `REQ-${String(id).padStart(5, "0")}`;
}

export const REQUEST_TYPE_LABEL: Record<RequestType, string> = {
  NEW_SCHOOL: "New school",
  UPGRADE: "Plan change",
};

export const REQUEST_STATUS_LABEL: Record<RequestStatus, string> = {
  PENDING_REVIEW: "Pending review",
  AWAITING_PAYMENT: "Approved · awaiting payment",
  PAYMENT_SUBMITTED: "Payment being verified",
  COMPLETED: "Completed",
  REJECTED: "Not approved",
  CANCELLED: "Cancelled",
};

export const REQUEST_STATUS_TONE: Record<RequestStatus, Tone> = {
  PENDING_REVIEW: "amber",
  AWAITING_PAYMENT: "blue",
  PAYMENT_SUBMITTED: "amber",
  COMPLETED: "green",
  REJECTED: "red",
  CANCELLED: "slate",
};

/** What the customer should know at each status (shown on the status page). */
export const REQUEST_STATUS_EXPLANATION: Record<RequestStatus, string> = {
  PENDING_REVIEW:
    "We have received your request and will review it shortly. Nothing has been charged and no subscription is active yet. We will contact you by email or phone.",
  AWAITING_PAYMENT:
    "Your request has been approved. Payment instructions and the amount due are shown on this page. Your school portal is activated after the payment is verified.",
  PAYMENT_SUBMITTED:
    "We have received your payment details and are verifying them. Your school portal is activated as soon as the payment is confirmed.",
  COMPLETED: "Your school is active. You can sign in with the login details we sent you.",
  REJECTED: "Unfortunately we could not approve this request. Nothing has been charged. Please contact us if you have questions.",
  CANCELLED: "This request was cancelled. Nothing has been charged.",
};

/** The customer journey, in order (used for the progress list). */
export const JOURNEY: { key: string; title: string }[] = [
  { key: "choose", title: "Choose a plan" },
  { key: "request", title: "Submit a registration request" },
  { key: "review", title: "Request approval" },
  { key: "payment", title: "Payment" },
  { key: "access", title: "School portal access" },
];

/** Index of the current journey step (0-based) for a request status. */
export function journeyStep(status: RequestStatus): number {
  switch (status) {
    case "PENDING_REVIEW":
      return 2;
    case "AWAITING_PAYMENT":
    case "PAYMENT_SUBMITTED":
      return 3;
    case "COMPLETED":
      return 5;
    default:
      return 2;
  }
}
