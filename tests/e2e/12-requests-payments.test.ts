import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Client, Form, PLAN_PREFIX, makeSchool, makeSuperAdmin, sys, testEmail, testPassword, uid } from "./lib";

const today = () => new Date().toISOString().slice(0, 10);
const tomorrowPlus = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
/** A tiny file that starts like a real PNG. */
const png = () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(64)])], { type: "image/png" });

const requestFields = (planId: number, email = testEmail("principal")) => ({
  planId: String(planId),
  schoolName: `E2E Journey School ${uid()}`,
  contactName: "Amina Shah",
  email,
  phone: "+92 300 1234567",
  city: "Lahore",
  expectedStudents: "180",
  message: "",
});

const paymentFields = (over: Record<string, string | Blob> = {}) => ({
  amount: "4500",
  method: "BANK_TRANSFER",
  reference: `TX-${uid()}`,
  paidOn: today(),
  payerName: "Amina Shah",
  note: "",
  ...over,
});

/** Visitor sends a new-school request; returns its id and private token. */
async function newRequest(planId: number) {
  const visitor = new Client();
  const fields = requestFields(planId);
  const r = await visitor.action("/request", "submitRequest", [undefined, new Form(fields)]);
  const m = /\/request\/status\/([A-Za-z0-9_-]{43})/.exec(r.redirect ?? "");
  assert.ok(m, `request accepted, got ${JSON.stringify(r.result)}`);
  const row = await sys((tx) => tx.subscriptionRequest.findFirstOrThrow({ where: { email: fields.email } }));
  return { id: row.id, token: m[1], visitor, fields };
}

test("request approval, payment, verification and activation (Phase 16)", async (t) => {
  const sa = await makeSuperAdmin();
  const admin = new Client();
  await admin.login(sa.email, sa.password);

  // Two plans: the customer asks for Standard, we approve Starter instead.
  const mk = (name: string, mb: number, price: number, students: number) =>
    sys((tx) =>
      tx.plan.create({
        data: { name: `${PLAN_PREFIX}${name} ${uid()}`, storageLimitBytes: BigInt(mb * 1024 * 1024), priceMinor: price, currency: "PKR", billingPeriod: "MONTHLY", studentLimit: students, features: [] },
      }),
    );
  const standard = await mk("Standard", 1024, 1_200_000, 300);
  const starter = await mk("Starter", 512, 500_000, 200);

  const settingsBefore = await sys((tx) => tx.platformSettings.findUniqueOrThrow({ where: { id: 1 } }));
  await sys((tx) => tx.platformSettings.update({ where: { id: 1 }, data: { paymentInstructions: "E2E Bank · Account 0123-456789" } }));

  try {
    let req: Awaited<ReturnType<typeof newRequest>>;

    await t.test("before approval the customer cannot pay", async () => {
      req = await newRequest(standard.id);
      const page = await req.visitor.get(`/request/status/${req.token}`);
      assert.match(page.text, /Pending review/);
      assert.doesNotMatch(page.text, /Send payment details/);
      const early = await req.visitor.action(`/request/status/${req.token}`, "submitPayment", [undefined, new Form({ token: req.token, ...paymentFields() })]);
      assert.match(JSON.stringify(early.result), /not waiting for a payment/);
      assert.equal(await sys((tx) => tx.paymentSubmission.count({ where: { requestId: req.id } })), 0);
    });

    await t.test("Super Admin approves a different plan and amount; the customer is told how to pay", async () => {
      const bad = await admin.action(`/super-admin/requests/${req.id}`, "approveRequest", [undefined, new Form({ requestId: String(req.id), planId: String(starter.id), amount: "abc", note: "" })]);
      assert.match(JSON.stringify(bad.result), /Enter the amount/);

      const ok = await admin.action(`/super-admin/requests/${req.id}`, "approveRequest", [
        undefined,
        new Form({ requestId: String(req.id), planId: String(starter.id), amount: "4500", note: "Starter fits your size better." }),
      ]);
      assert.match(JSON.stringify(ok.result), /Approved/);
      const row = await sys((tx) => tx.subscriptionRequest.findUniqueOrThrow({ where: { id: req.id } }));
      assert.equal(row.status, "AWAITING_PAYMENT");
      assert.equal(row.approvedPlanId, starter.id);
      assert.equal(row.amountDueMinor, 450_000);
      assert.equal(row.currency, "PKR");
      const again = await admin.action(`/super-admin/requests/${req.id}`, "approveRequest", [undefined, new Form({ requestId: String(req.id), planId: String(starter.id), amount: "1", note: "" })]);
      assert.match(JSON.stringify(again.result), /already been reviewed/);

      const mail = await sys((tx) => tx.emailOutbox.findFirstOrThrow({ where: { requestId: req.id, kind: "request.approved" } }));
      // Prices use a non-breaking space ("PKR\u00a04,500") so they never wrap; compare as plain text.
      assert.match(mail.body.replace(/\u00a0/g, " "), /Amount due: PKR 4,500/);
      assert.match(mail.body, /differs from the plan you requested/);
      assert.match(mail.body, /E2E Bank/);

      const page = await req.visitor.get(`/request/status/${req.token}`);
      assert.match(page.text, /Approved · awaiting payment/);
      assert.match(page.text, /Amount due: PKR 4,500/);
      assert.match(page.text, /differs from the plan you requested/);
      assert.match(page.text, /E2E Bank · Account 0123-456789/);
      assert.match(page.text, /Send payment details/);
    });

    let submissionId = 0;
    await t.test("customer sends payment details with a receipt; bad input is refused", async () => {
      const path = `/request/status/${req.token}`;
      const future = await req.visitor.action(path, "submitPayment", [undefined, new Form({ token: req.token, ...paymentFields({ paidOn: tomorrowPlus(5) }) })]);
      assert.match(JSON.stringify(future.result), /can't be in the future/);
      const html = new Blob(["<script>alert(1)</script>"], { type: "image/png" });
      const fake = await req.visitor.action(path, "submitPayment", [undefined, new Form({ token: req.token, ...paymentFields({ proof: html }) })]);
      assert.match(JSON.stringify(fake.result), /photo \(JPG, PNG, WebP\) or a PDF/);
      const noRef = await req.visitor.action(path, "submitPayment", [undefined, new Form({ token: req.token, ...paymentFields({ reference: "" }) })]);
      assert.match(JSON.stringify(noRef.result), /transaction or receipt reference/);
      const wrongToken = await req.visitor.action(path, "submitPayment", [undefined, new Form({ token: randomBytes(32).toString("base64url"), ...paymentFields() })]);
      assert.match(JSON.stringify(wrongToken.result), /not valid/);

      const ok = await req.visitor.action(path, "submitPayment", [undefined, new Form({ token: req.token, ...paymentFields({ proof: png() }) })]);
      assert.match(ok.redirect ?? "", /\?sent=1/);
      const s = await sys((tx) => tx.paymentSubmission.findFirstOrThrow({ where: { requestId: req.id } }));
      submissionId = s.id;
      assert.equal(s.status, "PENDING");
      assert.equal(s.amountMinor, 450_000);
      assert.equal(s.proofContentType, "image/png");
      assert.equal(s.proofBytes, 72);
      assert.equal(s.schoolId, null);
      assert.equal((await sys((tx) => tx.subscriptionRequest.findUniqueOrThrow({ where: { id: req.id } }))).status, "PAYMENT_SUBMITTED");
      const kinds = (await sys((tx) => tx.emailOutbox.findMany({ where: { requestId: req.id } }))).map((e) => e.kind);
      assert.ok(kinds.includes("payment.received") && kinds.includes("payment.admin_alert"));
      const received = await sys((tx) => tx.emailOutbox.findFirstOrThrow({ where: { requestId: req.id, kind: "payment.received" } }));
      assert.match(received.body, /NOT yet a confirmation/);

      const twice = await req.visitor.action(path, "submitPayment", [undefined, new Form({ token: req.token, ...paymentFields() })]);
      assert.match(JSON.stringify(twice.result), /already have payment details/);
      const page = await req.visitor.get(`${path}?sent=1`);
      assert.match(page.text, /Payment details received/);
      assert.match(page.text, /Being verified/);
    });

    await t.test("only the Super Admin can open the receipt, and it can never run as a web page", async () => {
      const proof = await admin.get(`/super-admin/requests/${req.id}/proof/${submissionId}`);
      assert.equal(proof.status, 200);
      assert.equal(proof.headers.get("content-type"), "image/png");
      assert.equal(proof.headers.get("x-content-type-options"), "nosniff");
      assert.match(proof.headers.get("content-security-policy") ?? "", /sandbox/);
      const school = await makeSchool({});
      const other = new Client();
      await other.login(school.admin.email, school.admin.password);
      const blocked = await other.get(`/super-admin/requests/${req.id}/proof/${submissionId}`);
      assert.notEqual(blocked.status, 200);
      assert.notEqual(blocked.headers.get("content-type"), "image/png");
    });

    await t.test("a rejected payment can be sent again", async () => {
      const r = await admin.action(`/super-admin/requests/${req.id}`, "rejectPayment", [undefined, new Form({ submissionId: String(submissionId), reason: "Reference not found in our bank statement." })]);
      assert.match(JSON.stringify(r.result), /Payment rejected/);
      assert.equal((await sys((tx) => tx.paymentSubmission.findUniqueOrThrow({ where: { id: submissionId } }))).status, "REJECTED");
      assert.equal((await sys((tx) => tx.subscriptionRequest.findUniqueOrThrow({ where: { id: req.id } }))).status, "AWAITING_PAYMENT");
      const page = await req.visitor.get(`/request/status/${req.token}`);
      assert.match(page.text, /We could not verify your last payment/);
      assert.match(page.text, /Reference not found in our bank statement\./);
      const again = await req.visitor.action(`/request/status/${req.token}`, "submitPayment", [undefined, new Form({ token: req.token, ...paymentFields() })]);
      assert.match(again.redirect ?? "", /\?sent=1/);
      submissionId = (await sys((tx) => tx.paymentSubmission.findFirstOrThrow({ where: { requestId: req.id, status: "PENDING" } }))).id;
    });

    const slug = `e2e-${uid()}`;
    const adminEmail = testEmail("owner");
    await t.test("verification creates the school, its admin, subscription and payment in one step", async () => {
      const base = { requestId: String(req.id), mode: "submission", submissionId: String(submissionId), timezone: "Asia/Karachi", adminName: "Amina Shah", adminEmail };
      const bad = await admin.action(`/super-admin/requests/${req.id}`, "activateRequest", [undefined, new Form({ ...base, slug: "Not A Slug!" })]);
      assert.match(JSON.stringify(bad.result), /lowercase letters/);
      assert.equal(await sys((tx) => tx.school.count({ where: { slug } })), 0, "nothing created on a validation error");
      assert.equal((await sys((tx) => tx.paymentSubmission.findUniqueOrThrow({ where: { id: submissionId } }))).status, "PENDING");

      const ok = await admin.action(`/super-admin/requests/${req.id}`, "activateRequest", [undefined, new Form({ ...base, slug })]);
      assert.match(JSON.stringify(ok.result), /is now active/);
      const school = await sys((tx) => tx.school.findUniqueOrThrow({ where: { slug }, include: { users: true, subscriptions: true, payments: true } }));
      assert.equal(school.status, "ACTIVE");
      assert.equal(school.users.length, 1);
      assert.equal(school.users[0].email, adminEmail);
      assert.equal(school.users[0].role, "SCHOOL_ADMIN");
      assert.equal(school.subscriptions.length, 1);
      const sub = school.subscriptions[0];
      assert.equal(sub.status, "ACTIVE");
      assert.equal(sub.planId, starter.id);
      assert.equal(sub.studentLimit, 200);
      assert.equal(sub.storageLimitBytes, BigInt(512 * 1024 * 1024));
      assert.equal(sub.priceMinor, 450_000);
      assert.equal(school.payments.length, 1);
      assert.equal(school.payments[0].amountMinor, 450_000);
      assert.equal(school.payments[0].subscriptionId, sub.id);
      const s = await sys((tx) => tx.paymentSubmission.findUniqueOrThrow({ where: { id: submissionId } }));
      assert.equal(s.status, "APPROVED");
      assert.equal(s.paymentId, school.payments[0].id);
      const r = await sys((tx) => tx.subscriptionRequest.findUniqueOrThrow({ where: { id: req.id } }));
      assert.equal(r.status, "COMPLETED");
      assert.equal(r.schoolId, school.id);
      assert.equal(r.subscriptionId, sub.id);
      assert.equal(r.adminUserId, school.users[0].id);
      const mail = await sys((tx) => tx.emailOutbox.findFirstOrThrow({ where: { requestId: req.id, kind: "school.activated" } }));
      assert.match(mail.body, /Set up your login/);
      assert.match(mail.body, /Your payment has been approved\. Please log in to take the next step\./);
      assert.match(mail.subject, /Your payment has been approved/);
      assert.match(mail.body, /\/login/);
      assert.ok(!mail.body.includes(req.token), "no private link in later emails");

      const twice = await admin.action(`/super-admin/requests/${req.id}`, "activateRequest", [undefined, new Form({ ...base, slug: `e2e-${uid()}` })]);
      assert.match(JSON.stringify(twice.result), /not waiting for payment/);
      assert.equal(await sys((tx) => tx.school.count({ where: { name: req.fields.schoolName } })), 1, "never activated twice");
    });

    await t.test("the customer chooses their own password from the status link, then is signed in", async () => {
      const guess = await new Client().login(adminEmail, testPassword());
      assert.match(guess.text, /Invalid email or password/, "nobody knows the initial password");
      const page = await req.visitor.get(`/request/status/${req.token}`);
      assert.match(page.text, /Set up your login/);
      const setupPage = await req.visitor.get(`/request/status/${req.token}/setup`);
      assert.match(setupPage.text, new RegExp(adminEmail.replace(/[.+]/g, "\\$&")));

      const path = `/request/status/${req.token}/setup`;
      const mismatch = await req.visitor.action(path, "setupAccount", [undefined, new Form({ token: req.token, password: "LongEnough-123", confirm: "Different-123" })]);
      assert.match(JSON.stringify(mismatch.result), /do not match/);
      const password = testPassword();
      const ok = await req.visitor.action(path, "setupAccount", [undefined, new Form({ token: req.token, password, confirm: password })]);
      assert.match(ok.redirect ?? "", /\/school/);
      const home = await req.visitor.get("/school");
      assert.equal(home.status, 200);
      assert.match(home.text, /Welcome, Amina/);
      const reuse = await new Client().action(path, "setupAccount", [undefined, new Form({ token: req.token, password: testPassword(), confirm: "x" })]);
      assert.match(JSON.stringify(reuse.result), /do not match|already been set up/);
      const reuse2 = await new Client().action(path, "setupAccount", [undefined, new Form({ token: req.token, password, confirm: password })]);
      assert.match(JSON.stringify(reuse2.result), /already been set up/);
      const login = await new Client().login(adminEmail, password);
      assert.ok(login.location?.endsWith("/school") || login.html.includes("/school"), "can sign in with the chosen password");
    });

    await t.test("free approval: nothing to pay, activate directly", async () => {
      const free = await newRequest(starter.id);
      await admin.action(`/super-admin/requests/${free.id}`, "approveRequest", [undefined, new Form({ requestId: String(free.id), planId: String(starter.id), amount: "0", note: "" })]);
      const page = await free.visitor.get(`/request/status/${free.token}`);
      assert.doesNotMatch(page.text, /Send payment details/);
      const s2 = `e2e-${uid()}`;
      const ok = await admin.action(`/super-admin/requests/${free.id}`, "activateRequest", [
        undefined,
        new Form({ requestId: String(free.id), mode: "free", slug: s2, timezone: "Asia/Karachi", adminName: "Free Admin", adminEmail: testEmail("free") }),
      ]);
      assert.match(JSON.stringify(ok.result), /is now active/);
      const school = await sys((tx) => tx.school.findUniqueOrThrow({ where: { slug: s2 }, include: { payments: true, subscriptions: true } }));
      assert.equal(school.payments.length, 0, "no payment recorded for a free activation");
      assert.equal(school.subscriptions[0].priceMinor, 0);
    });

    await t.test("payment received another way (cash) is recorded by the Super Admin", async () => {
      const cash = await newRequest(standard.id);
      await admin.action(`/super-admin/requests/${cash.id}`, "approveRequest", [undefined, new Form({ requestId: String(cash.id), planId: String(standard.id), amount: "12000", note: "" })]);
      const s3 = `e2e-${uid()}`;
      const ok = await admin.action(`/super-admin/requests/${cash.id}`, "activateRequest", [
        undefined,
        new Form({ requestId: String(cash.id), mode: "manual", amount: "12000", method: "CASH", reference: "Receipt 42", paidOn: today(), slug: s3, timezone: "Asia/Karachi", adminName: "Cash Admin", adminEmail: testEmail("cash") }),
      ]);
      assert.match(JSON.stringify(ok.result), /is now active/);
      const pay = await sys((tx) => tx.payment.findFirstOrThrow({ where: { school: { slug: s3 } } }));
      assert.equal(pay.method, "CASH");
      assert.equal(pay.amountMinor, 1_200_000);
      assert.equal(pay.reference, "Receipt 42");
    });

    await t.test("a rejected request shows the reason and accepts no payment", async () => {
      const no = await newRequest(standard.id);
      const bad = await admin.action(`/super-admin/requests/${no.id}`, "rejectRequest", [undefined, new Form({ requestId: String(no.id), reason: "" })]);
      assert.match(JSON.stringify(bad.result), /short reason/);
      const ok = await admin.action(`/super-admin/requests/${no.id}`, "rejectRequest", [undefined, new Form({ requestId: String(no.id), reason: "We do not serve this region yet." })]);
      assert.match(JSON.stringify(ok.result), /rejected/);
      const page = await no.visitor.get(`/request/status/${no.token}`);
      assert.match(page.text, /Not approved/);
      assert.match(page.text, /We do not serve this region yet\./);
      assert.ok(await sys((tx) => tx.emailOutbox.findFirst({ where: { requestId: no.id, kind: "request.rejected" } })));
    });
  } finally {
    await sys((tx) => tx.platformSettings.update({ where: { id: 1 }, data: { paymentInstructions: settingsBefore.paymentInstructions } }));
  }
});

test("plan upgrades from the School Admin portal keep all data (Phase 16)", async (t) => {
  const sa = await makeSuperAdmin();
  const admin = new Client();
  await admin.login(sa.email, sa.password);
  const big = await sys((tx) =>
    tx.plan.create({ data: { name: `${PLAN_PREFIX}Big ${uid()}`, storageLimitBytes: BigInt(1536 * 1024 * 1024), priceMinor: 1_500_000, currency: "PKR", billingPeriod: "MONTHLY", studentLimit: 500, features: [] } }),
  );
  const school = await makeSchool({ quotaMb: 5 });
  const head = new Client();
  await head.login(school.admin.email, school.admin.password);

  // Some existing data that must survive the upgrade.
  await sys(async (tx) => {
    for (let i = 0; i < 3; i++) {
      const s = await tx.student.create({ data: { schoolId: school.id, studentCode: `U-${i}`, fullName: `Upgrade Kid ${i}`, qrToken: randomBytes(16).toString("base64url") } });
      await tx.attendance.create({ data: { schoolId: school.id, studentId: s.id, date: new Date(`${today()}T00:00:00Z`), status: "PRESENT", source: "QR_SCAN" } });
    }
  });
  const before = await sys((tx) => tx.subscription.findFirstOrThrow({ where: { schoolId: school.id, status: "ACTIVE" } }));
  let requestId = 0;

  await t.test("My plan shows the current plan and limits; a School Admin can request a change", async () => {
    const page = await head.get("/school/plan");
    assert.equal(page.status, 200);
    assert.match(page.text, /Current plan/);
    assert.match(page.text, /3 of unlimited active/);
    assert.match(page.text, /Change plan/);

    const r = await head.action("/school/plan", "requestUpgrade", [undefined, new Form({ planId: String(big.id), note: "We are growing." })]);
    assert.match(JSON.stringify(r.result), /sent/);
    const req = await sys((tx) => tx.subscriptionRequest.findFirstOrThrow({ where: { schoolId: school.id, status: "PENDING_REVIEW" } }));
    requestId = req.id;
    assert.equal(req.type, "UPGRADE");
    assert.equal(req.requestedPlanId, big.id);
    assert.equal(req.message, "We are growing.");
    const dup = await head.action("/school/plan", "requestUpgrade", [undefined, new Form({ planId: String(big.id), note: "" })]);
    assert.match(JSON.stringify(dup.result), /already have an open plan request/);
    assert.ok(await sys((tx) => tx.emailOutbox.findFirst({ where: { requestId, kind: "upgrade.admin_alert", toAddress: sa.email } })));
    assert.match((await admin.get("/super-admin/requests")).text, new RegExp(school.name));
  });

  await t.test("a pending request can be cancelled, then requested again", async () => {
    const early = await head.action("/school/plan", "submitUpgradePayment", [undefined, new Form({ requestId: String(requestId), ...paymentFields() })]);
    assert.match(JSON.stringify(early.result), /not waiting for a payment/);
    const c = await head.action("/school/plan", "cancelUpgrade", [undefined, new Form({ requestId: String(requestId) })]);
    assert.equal((c.result as { ok?: boolean }).ok, true);
    assert.equal((await sys((tx) => tx.subscriptionRequest.findUniqueOrThrow({ where: { id: requestId } }))).status, "CANCELLED");
    await head.action("/school/plan", "requestUpgrade", [undefined, new Form({ planId: String(big.id), note: "" })]);
    requestId = (await sys((tx) => tx.subscriptionRequest.findFirstOrThrow({ where: { schoolId: school.id, status: "PENDING_REVIEW" } }))).id;
  });

  await t.test("another school cannot see or pay this request", async () => {
    const other = await makeSchool({});
    const c = new Client();
    await c.login(other.admin.email, other.admin.password);
    assert.doesNotMatch((await c.get("/school/plan")).text, new RegExp(`REQ-${String(requestId).padStart(5, "0")}`));
    await admin.action(`/super-admin/requests/${requestId}`, "approveRequest", [undefined, new Form({ requestId: String(requestId), planId: String(big.id), amount: "15000", note: "" })]);
    const steal = await c.action("/school/plan", "submitUpgradePayment", [undefined, new Form({ requestId: String(requestId), ...paymentFields({ amount: "15000" }) })]);
    assert.match(JSON.stringify(steal.result), /Request not found/);
    assert.equal(await sys((tx) => tx.paymentSubmission.count({ where: { requestId } })), 0);
  });

  await t.test("after approval the school sees the amount and sends payment details", async () => {
    const note = await sys((tx) => tx.notification.findFirst({ where: { schoolId: school.id, title: "Your plan change was approved" } }));
    assert.ok(note, "in-app notification for the school");
    const page = await head.get("/school/plan");
    assert.match(page.text, /Amount due: PKR 15,000/);
    assert.match(page.text, /Send payment details/);
    const r = await head.action("/school/plan", "submitUpgradePayment", [undefined, new Form({ requestId: String(requestId), ...paymentFields({ amount: "15000", method: "ONLINE" }) })]);
    assert.match(JSON.stringify(r.result), /verifying your payment/);
    const s = await sys((tx) => tx.paymentSubmission.findFirstOrThrow({ where: { requestId } }));
    assert.equal(s.schoolId, school.id);
    assert.equal(s.status, "PENDING");
    assert.equal((await sys((tx) => tx.subscriptionRequest.findUniqueOrThrow({ where: { id: requestId } }))).status, "PAYMENT_SUBMITTED");
    const cancel = await head.action("/school/plan", "cancelUpgrade", [undefined, new Form({ requestId: String(requestId) })]);
    assert.match(JSON.stringify(cancel.result), /being verified/);
  });

  await t.test("verification switches the plan: new limits, same students and attendance", async () => {
    const s = await sys((tx) => tx.paymentSubmission.findFirstOrThrow({ where: { requestId, status: "PENDING" } }));
    const r = await admin.action(`/super-admin/requests/${requestId}`, "activateRequest", [
      undefined,
      new Form({ requestId: String(requestId), mode: "submission", submissionId: String(s.id), removeCustomQuota: "on" }),
    ]);
    assert.match(JSON.stringify(r.result), /All existing data is unchanged/);
    const subs = await sys((tx) => tx.subscription.findMany({ where: { schoolId: school.id }, orderBy: { id: "asc" } }));
    assert.equal(subs.find((x) => x.id === before.id)?.status, "CANCELLED", "old subscription closed");
    const now = subs.find((x) => x.status === "ACTIVE");
    assert.ok(now && now.planId === big.id);
    assert.equal(now.studentLimit, 500);
    assert.equal(now.storageLimitBytes, BigInt(1536 * 1024 * 1024), "the new plan's total, not old + new");
    const after = await sys((tx) => tx.school.findUniqueOrThrow({ where: { id: school.id } }));
    assert.equal(after.storageQuotaOverrideBytes, null, "custom quota removed so the plan limit applies");
    assert.equal(await sys((tx) => tx.student.count({ where: { schoolId: school.id } })), 3);
    assert.equal(await sys((tx) => tx.attendance.count({ where: { schoolId: school.id } })), 3);
    assert.ok(await sys((tx) => tx.notification.findFirst({ where: { schoolId: school.id, title: { startsWith: "Your plan is now" } } })));
    const page = await head.get("/school/plan");
    assert.match(page.text, /3 of 500 active/);
    assert.match(page.text, new RegExp(big.name));
  });

  await t.test("a free plan change is activated immediately on approval", async () => {
    await head.action("/school/plan", "requestUpgrade", [undefined, new Form({ planId: String(big.id), note: "Renewal" })]);
    const id = (await sys((tx) => tx.subscriptionRequest.findFirstOrThrow({ where: { schoolId: school.id, status: "PENDING_REVIEW" } }))).id;
    const r = await admin.action(`/super-admin/requests/${id}`, "approveRequest", [undefined, new Form({ requestId: String(id), planId: String(big.id), amount: "0", note: "" })]);
    assert.match(JSON.stringify(r.result), /no payment needed/);
    assert.equal((await sys((tx) => tx.subscriptionRequest.findUniqueOrThrow({ where: { id } }))).status, "COMPLETED");
    assert.equal(await sys((tx) => tx.student.count({ where: { schoolId: school.id } })), 3);
  });
});
