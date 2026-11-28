import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Client, EMAIL_DOMAIN, Form, PLAN_PREFIX, makeSchool, makeSuperAdmin, sys, testEmail, uid } from "./lib";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** A complete, valid request form (override fields per test). */
const requestForm = (planId: number, over: Record<string, string> = {}) =>
  new Form({
    planId: String(planId),
    schoolName: "E2E Sunrise Public School",
    contactName: "Amina Shah",
    email: testEmail("principal"),
    phone: "+92 300 1234567",
    city: "Lahore",
    expectedStudents: "450",
    message: "We have two campuses.",
    ...over,
  });

test("public website, plans and requests (Phase 15)", async (t) => {
  const sa = await makeSuperAdmin();
  const admin = new Client();
  await admin.login(sa.email, sa.password);
  const planName = `${PLAN_PREFIX}Gold ${uid()}`;
  const retiredName = `${PLAN_PREFIX}Old ${uid()}`;
  let planId = 0;
  let retiredId = 0;

  await t.test("plans: student limit, features and display order are validated and saved", async () => {
    const base = {
      name: planName,
      description: "For growing schools",
      storageLimitMb: "1024",
      price: "15000",
      currency: "PKR",
      billingPeriod: "MONTHLY",
      studentLimit: "300",
      features: "QR card attendance\n\n- Excel student import\n  Monthly register  ",
      sortOrder: "5",
    };
    const bad = await admin.action("/super-admin/plans/new", "savePlan", [
      undefined,
      new Form({ ...base, studentLimit: "0", sortOrder: "abc", features: Array.from({ length: 21 }, (_, i) => `F${i}`).join("\n") }),
    ]);
    const msg = JSON.stringify(bad.result);
    assert.match(msg, /whole number of students/);
    assert.match(msg, /At most 20 features/);
    assert.match(msg, /between -999 and 999/);

    const ok = await admin.action("/super-admin/plans/new", "savePlan", [undefined, new Form(base)]);
    assert.match(ok.redirect ?? "", /\/super-admin\/plans\?saved=1/);
    const plan = await sys((tx) => tx.plan.findUniqueOrThrow({ where: { name: planName } }));
    assert.equal(plan.studentLimit, 300);
    assert.deepEqual(plan.features, ["QR card attendance", "Excel student import", "Monthly register"]);
    assert.equal(plan.sortOrder, 5);
    planId = plan.id;

    // Empty student limit = unlimited; then retire it.
    const ok2 = await admin.action("/super-admin/plans/new", "savePlan", [undefined, new Form({ ...base, name: retiredName, studentLimit: "", features: "" })]);
    assert.match(ok2.redirect ?? "", /saved=1/);
    const retired = await sys((tx) => tx.plan.findUniqueOrThrow({ where: { name: retiredName } }));
    assert.equal(retired.studentLimit, null);
    assert.deepEqual(retired.features, []);
    retiredId = retired.id;
    await admin.action("/super-admin/plans", "setPlanActive", [undefined, new Form({ planId: String(retiredId), active: "false" })]);
    assert.match((await admin.get("/super-admin/plans")).text, /Unlimited/);
  });

  await t.test("public pages load; pricing shows active plans with limits and features only", async () => {
    const visitor = new Client();
    const pricing = await visitor.get("/pricing");
    assert.equal(pricing.status, 200);
    assert.match(pricing.text, new RegExp(planName));
    assert.match(pricing.text, /PKR 15,000/);
    assert.match(pricing.text, /Up to 300 students/);
    assert.match(pricing.text, /1 GB storage/);
    assert.match(pricing.text, /Excel student import/);
    assert.match(pricing.text, /Request this plan/);
    assert.doesNotMatch(pricing.text, new RegExp(retiredName));
    assert.ok(pricing.html.includes(`/request?plan=${planId}`));

    const home = await visitor.get("/");
    assert.equal(home.status, 200);
    assert.match(home.text, /Attendance and student records, in one simple system/);
    assert.match(home.text, new RegExp(planName));
    assert.match(home.text, /Log in/);

    const how = await visitor.get("/how-it-works");
    assert.match(how.text, /does not activate a subscription and does not charge you/);
    for (const step of ["Choose a plan", "Submit a registration request", "Wait for approval", "Complete payment", "Receive school portal access"]) {
      assert.match(how.text, new RegExp(step));
    }
    assert.equal((await visitor.get("/about")).status, 200);
    assert.match((await visitor.get("/contact")).text, /Send a message/);

    // A signed-in user sees "Dashboard" instead of "Log in"; /dashboard sends them to their portal.
    assert.match((await admin.get("/pricing")).text, /Dashboard/);
    const dash = await admin.get("/dashboard");
    assert.ok(dash.location?.endsWith("/super-admin") || dash.html.includes("NEXT_REDIRECT;replace;/super-admin;"));
  });

  await t.test("request form: preselected plan, validation, retired plan, honeypot", async () => {
    const visitor = new Client();
    const page = await visitor.get(`/request?plan=${planId}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /Request access for your school/);
    assert.match(page.text, /Selected plan/);
    assert.ok(page.html.includes(`<option value="${planId}" selected=""`), "plan preselected");
    assert.match((await visitor.get(`/request?plan=${retiredId}`)).text, /no longer available/);

    const bad = await visitor.action("/request", "submitRequest", [
      undefined,
      requestForm(planId, { schoolName: "", contactName: "", email: "nope", phone: "12", expectedStudents: "abc" }),
    ]);
    const msg = JSON.stringify(bad.result);
    assert.match(msg, /Enter the school name/);
    assert.match(msg, /Enter the contact person/);
    assert.match(msg, /valid email/);
    assert.match(msg, /valid phone/);
    assert.match(msg, /whole number/);

    const retired = await visitor.action("/request", "submitRequest", [undefined, requestForm(retiredId)]);
    assert.match(JSON.stringify(retired.result), /no longer available/);

    const botEmail = testEmail("bot");
    const bot = await visitor.action("/request", "submitRequest", [undefined, requestForm(planId, { email: botEmail, website: "http://spam.example" })]);
    assert.match(JSON.stringify(bot.result), /received/);
    assert.equal(await sys((tx) => tx.subscriptionRequest.count({ where: { email: botEmail } })), 0, "honeypot submission is not saved");
  });

  let requestId = 0;
  let token = "";
  await t.test("a valid request is saved, alerts the Super Admin and gives a private status link", async () => {
    const visitor = new Client();
    const email = testEmail("principal");
    const r = await visitor.action("/request", "submitRequest", [undefined, requestForm(planId, { email: email.toUpperCase() })]);
    const m = /\/request\/status\/([A-Za-z0-9_-]{43})\?new=1/.exec(r.redirect ?? "");
    assert.ok(m, `redirect to status page, got ${r.redirect}`);
    token = m[1];

    const row = await sys((tx) => tx.subscriptionRequest.findFirstOrThrow({ where: { email } }));
    requestId = row.id;
    assert.equal(row.status, "PENDING_REVIEW");
    assert.equal(row.type, "NEW_SCHOOL");
    assert.equal(row.requestedPlanId, planId);
    assert.equal(row.expectedStudents, 450);
    assert.equal(row.statusTokenHash, sha256(token), "only the token's hash is stored");
    assert.equal(row.schoolId, null);

    const emails = await sys((tx) => tx.emailOutbox.findMany({ where: { requestId } }));
    const customer = emails.find((e) => e.kind === "request.received");
    assert.ok(customer && customer.toAddress === email && customer.status === "QUEUED");
    assert.ok(customer.body.includes(`/request/status/${token}`), "customer email holds the status link");
    assert.match(customer.body, /does not activate a subscription or charge you/);
    const alert = emails.find((e) => e.kind === "request.admin_alert" && e.toAddress === sa.email);
    assert.ok(alert, "Super Admin is alerted by email");
    assert.ok(!alert.body.includes(token), "the admin alert never contains the customer's private link");
    assert.equal(await sys((tx) => tx.auditLog.count({ where: { action: "request.create", entityId: String(requestId) } })), 1);

    const status = await visitor.get(`/request/status/${token}?new=1`);
    assert.equal(status.status, 200);
    assert.match(status.text, /Your request has been sent/);
    assert.match(status.text, /Pending review/);
    assert.match(status.text, /E2E Sunrise Public School/);
    assert.match(status.text, new RegExp(`REQ-${String(requestId).padStart(5, "0")}`));
    assert.match(status.html, /<meta name="robots" content="noindex, nofollow"/);
    assert.match(status.html, /<meta name="referrer" content="no-referrer"/);

    // Unknown or malformed tokens show "Page not found" and no request data. (With streaming,
    // Next.js keeps HTTP 200 for not-found inside a page and adds a noindex tag.)
    for (const bad of [randomBytes(32).toString("base64url"), "not-a-token"]) {
      const res = await visitor.get(`/request/status/${bad}`);
      assert.match(res.text, /Page not found/, `not found for ${bad}`);
      assert.doesNotMatch(res.text, /E2E Sunrise Public School|Pending review/);
    }
  });

  await t.test("the Super Admin sees the request; other users cannot", async () => {
    const list = await admin.get("/super-admin/requests");
    assert.match(list.text, /E2E Sunrise Public School/);
    assert.match(list.text, /Pending review/);
    const detail = await admin.get(`/super-admin/requests/${requestId}`);
    assert.match(detail.text, /Amina Shah/);
    assert.match(detail.text, /We have two campuses\./);
    assert.match(detail.text, new RegExp(planName));
    assert.match((await admin.get("/super-admin/emails")).text, /We received your request/);
    assert.match((await admin.get("/super-admin")).text, /school request(s)? to review/);

    const school = await makeSchool({});
    const schoolAdmin = new Client();
    await schoolAdmin.login(school.admin.email, school.admin.password);
    const blocked = await schoolAdmin.get("/super-admin/requests");
    assert.ok(blocked.location?.endsWith("/school") || blocked.html.includes("NEXT_REDIRECT;replace;/school;"), "School Admin is sent away");
    const anon = await new Client().get(`/super-admin/requests/${requestId}`);
    assert.match(anon.location ?? "", /\/login/);
  });

  await t.test("the status page still shows the plan after it is retired", async () => {
    await admin.action("/super-admin/plans", "setPlanActive", [undefined, new Form({ planId: String(planId), active: "false" })]);
    try {
      const visitor = new Client();
      assert.doesNotMatch((await visitor.get("/pricing")).text, new RegExp(planName));
      const status = await visitor.get(`/request/status/${token}`);
      assert.equal(status.status, 200);
      assert.match(status.text, new RegExp(planName));
    } finally {
      await admin.action("/super-admin/plans", "setPlanActive", [undefined, new Form({ planId: String(planId), active: "true" })]);
    }
  });

  await t.test("spam limit: at most 5 requests per IP address per hour", async () => {
    const visitor = new Client();
    visitor.headers["x-forwarded-for"] = `198.51.100.${1 + (randomBytes(1)[0] % 250)}`;
    for (let i = 0; i < 5; i++) {
      const r = await visitor.action("/request", "submitRequest", [undefined, requestForm(planId)]);
      assert.match(r.redirect ?? "", /^\/request\/status\//, `request ${i + 1} accepted`);
    }
    const sixth = await visitor.action("/request", "submitRequest", [undefined, requestForm(planId)]);
    assert.match(JSON.stringify(sixth.result), /Too many requests/);
  });

  await t.test("contact form saves the message and alerts the Super Admin", async () => {
    const visitor = new Client();
    const bad = await visitor.action("/contact", "sendContactMessage", [undefined, new Form({ name: "", email: "x", phone: "", schoolName: "", message: "" })]);
    assert.match(JSON.stringify(bad.result), /Enter your name/);
    assert.match(JSON.stringify(bad.result), /valid email/);

    const email = testEmail("visitor");
    const ok = await visitor.action("/contact", "sendContactMessage", [
      undefined,
      new Form({ name: "Bilal Ahmed", email, phone: "", schoolName: "E2E Crescent School", message: "Do you offer a yearly plan?" }),
    ]);
    assert.match(JSON.stringify(ok.result), /Your message has been sent/);
    const msg = await sys((tx) => tx.contactMessage.findFirstOrThrow({ where: { email } }));
    assert.equal(msg.isHandled, false);
    assert.equal(msg.phone, null);
    const alert = await sys((tx) => tx.emailOutbox.findFirst({ where: { contactMessageId: msg.id, toAddress: sa.email } }));
    assert.ok(alert && alert.kind === "contact.admin_alert");

    const inbox = await admin.get("/super-admin/requests?tab=messages");
    assert.match(inbox.text, /Do you offer a yearly plan\?/);
    const r = await admin.action("/super-admin/requests?tab=messages", "setMessageHandled", [undefined, new Form({ messageId: msg.id, handled: "true" })]);
    assert.equal((r.result as { ok?: boolean }).ok, true);
    assert.equal((await sys((tx) => tx.contactMessage.findUniqueOrThrow({ where: { id: msg.id } }))).isHandled, true);
  });

  await t.test("assigning a plan to a school copies its student limit", async () => {
    const school = await makeSchool({ plan: false });
    const today = new Date().toISOString().slice(0, 10);
    const r = await admin.action(`/super-admin/schools/${school.id}`, "assignPlan", [
      undefined,
      new Form({ schoolId: String(school.id), planId: String(planId), status: "ACTIVE", startsOn: today, endsOn: "", notes: "" }),
    ]);
    assert.match(JSON.stringify(r.result), /saved/);
    const sub = await sys((tx) => tx.subscription.findFirstOrThrow({ where: { schoolId: school.id } }));
    assert.equal(sub.studentLimit, 300);
    assert.match((await admin.get(`/super-admin/schools/${school.id}`)).text, /300 students/);
  });

  // Sanity: nothing from this test used a real (non-test) email address.
  const leaked = await sys((tx) => tx.subscriptionRequest.count({ where: { id: requestId, NOT: { email: { endsWith: `@${EMAIL_DOMAIN}` } } } }));
  assert.equal(leaked, 0);
});
