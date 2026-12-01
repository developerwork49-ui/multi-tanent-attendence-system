# Student Attendance SaaS

A multi-school attendance system. A **Super Admin** runs the platform: schools, School Admin logins, plans, subscriptions, payments and storage. Each **School Admin** manages only their own school: students, classes, Excel import, QR attendance scanning and the monthly register. Students make and print their own QR ID card on the public `/student-card` page (the only place cards are made).

Every school's data is walled off twice: in the application code, and by **PostgreSQL Row-Level Security**. The database itself refuses to show or change another school's rows.

## Tech

Next.js 16 (App Router, Server Actions) · React 19 · Prisma 7 · PostgreSQL · Tailwind CSS 4 · Zod.
Small helpers: `qrcode` (QR images), `jsqr` (camera decoding fallback), `read-excel-file` / `write-excel-file` (import + template).

## Design

Clean, professional white and black interface (Inter font, hairline borders, no animation library). Colour is used only for meaning: green = present/active, red = absent/error, amber = warning.

- Shared building blocks live in `src/components/ui.tsx` (PageHeader, Card, Stat/StatGrid, Badge, Alert, Button, Field, table styles, Pagination, BarChart, Meter). Build new screens from these instead of styling by hand.
- Theme notes are at the top of `src/app/globals.css`.

## Local setup

1. PostgreSQL running locally with the `attendance_dev` and `attendance_shadow` databases (see `.env.example`).
2. `cp .env.example .env` and fill in the connection strings.
3. `npm install`
4. `npm run db:deploy` to apply all migrations (including Row-Level Security).
5. `npm run create-super-admin` to create the first Super Admin login (asks for the details).
6. `npm run dev` and open http://localhost:3000 (development mode: each page is compiled the first time you open it, so first visits are slow).
7. For normal speed use the production build: `npm run preview` (= `next build && next start`), then open http://localhost:3000.

Forgot a password? `npm run reset-password` (asks for the email and a new hidden password; signs that account out everywhere).

## Checks

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | TypeScript |
| `npm run lint` | ESLint |
| `npm run db:test` | Database safety rules and Row-Level Security (runs in a transaction that is rolled back) |
| `npm run build && npm run test:e2e` | End-to-end tests against a production build on port 3123. Test data is marked and removed afterwards. (CPU-heavy: on a small laptop, rely on the Vercel build instead.) |
| `npm run load-test` | 500-student load test against a running app: see `docs/load-test.md`. Never against production. |

## Main areas

| Path | Who | What |
| --- | --- | --- |
| `/`, `/pricing`, `/how-it-works`, `/about`, `/contact` | Anyone | Public website. Pricing shows the active plans from the database |
| `/request?plan=<id>` | Anyone | Registration request form for a plan |
| `/request/status/<token>` | Customer | Private status link: request status, payment instructions, "I have paid" form, and after activation "Set up your login" (`/setup`) |
| `/super-admin/requests` | Super Admin | New school and plan-change requests (approve with any plan and amount, reject, verify payments, activate) and contact-form messages |
| `/school/plan` | School Admin | Current plan, storage and student usage, plan-change requests and payment |
| `/super-admin/emails` | Super Admin | Email outbox (no email service connected yet: emails stay queued here) |
| `/super-admin` | Super Admin | Dashboard, "needs attention" list, recent activity |
| `/super-admin/schools` | Super Admin | Create/edit schools, School Admins, subscription, payments |
| `/super-admin/plans`, `/subscriptions`, `/payments`, `/storage` | Super Admin | Billing and storage overview |
| `/super-admin/database` | Super Admin | Real PostgreSQL sizes per table, daily growth, plan limit and "full in N days", per-school size estimates, and which database role the app uses |
| `/super-admin/notifications` | Super Admin | Send messages to one school or all schools; see who read them |
| `/super-admin/settings` | Super Admin | Platform name, support contact, upgrade message, default time zone |
| `/school` | School Admin | Dashboard: present today, 7-day chart, storage, subscription |
| `/school/scan` | School Admin | QR attendance: camera, or a USB/Bluetooth handheld scanner |
| `/school/attendance` | School Admin | Monthly register, Edit mode corrections, CSV export, today's automatic closing status |
| `/school/counters` | School Admin | Counter logins (create, new password, disable) and counter computers (last contact, scans not sent yet, retire) |
| `/school/reports`, `/settings` | School Admin | Attendance reports, attendance schedule and school profile (classes have sections; students have GR No., roll number and CNIC / B-Form) |
| `/student-card` | Students (public) | Stand-alone page: CNIC / B-Form + date of birth → a portrait, double-sided ID card. Front: school, photo, name, class, roll no. Back: name, father name, CNIC, class, phone, attendance QR, principal's signature line and instructions. The photo is added **in the browser only** (never uploaded). Prints full-bleed as two card-sized pages (54 × 85.6 mm, for a card printer or PDF) or both sides on one A4 sheet with rounded cut lines; long names, classes and school names wrap instead of being cut off. **The only place student cards are made** |
| `/counter` | Counter login | Full-screen attendance counter: handheld scanner or webcam, search by GR No./roll/name, spreadsheet register. Works offline (installable). |
| `/school/students`, `/classes`, `/import` | School Admin | Students, classes, Excel/CSV import (School Admins manage student data; they do not make cards). Storage is shown only as usage against the limit (Dashboard, My plan); the detailed database breakdown is Super Admin only (`/super-admin/database`) |
| `/school/notifications` | School Admin | Messages from the platform (unread badge in the menu), account alerts, support contact |

## Important rules

- **QR codes** contain only a random token (`ATT1:<token>`), never personal data. Issuing a new code (student page, School Admin) makes the old card stop working; the student prints a new card on `/student-card`.
- **Tenant isolation (two walls)**: (1) every app transaction starts with `app_enter_scope()`, which switches to the limited role `attendance_runtime` so Row-Level Security applies even when the login role (e.g. Neon's `neondb_owner`) could bypass it, and refuses to run if it still could; (2) School Admin and Counter scopes add `school_id = <own school>` to every query and refuse writes for another school (`src/lib/db-scope.ts`). Only the Super Admin scope sees all schools. Check a live database with `npm run verify:isolation` (read-only); `npm run test:isolation` runs the automated isolation tests.
- **Attendance is stored by month**: one row per student per month in `attendance_months` (`days_data` = `{"1":"P","2":"A",...}`, `days_meta` = when / how / who per day) instead of one row per day — about 12 rows a year per student. One mark per student per day, using the school's own time zone; simultaneous scans can't double-count (the month row is locked while a mark is decided). All access goes through `src/lib/attendance-store.ts`.
- **Subscription expired (or no plan)**: the School Admin can still sign in, view and download everything and renew, but can **not** add students and can **not** mark attendance (scanner, counter, register, closing days — the API refuses with a clear message; an offline counter keeps its unsent scans). "Renew subscription" on My plan sends a renewal request; once the Super Admin verifies the payment, a new billing period starts that moment.
- **Storage quota** = the school's custom quota, otherwise its current plan's limit. When it is full, new students, imports and photos are blocked; a full quota never blocks attendance.
- **Students are never deleted once they have attendance history.** Deactivate them instead.
- Imports are all-or-nothing and are re-checked on import, even after a preview.
- **Plans** define a storage limit, an optional student limit and a list of features. Subscriptions copy the limits when they start, so later plan edits never change an existing customer. Retired plans are hidden from the website.
- **The public website runs with its own database role (`public`)**: it can read active plans, add a new-school request (and read back only the request whose status token it presents) and add a contact message. Nothing else. Forms have a hidden honeypot field and limits of 5 submissions per IP address per hour (and 3 requests per email address per day).
- **Requests never activate anything by themselves.** The flow is: request → Super Admin approves (may choose another plan and amount) → customer pays and sends the reference and an optional receipt (image or PDF, max 2 MB) → Super Admin verifies → activation. Activation is one database transaction: for a new school it creates the school, its first School Admin (with an unknown random password), the subscription and the payment; the customer then chooses their own password from their private status link (valid 30 days). Payments received another way (e.g. cash) can be entered by the Super Admin; an approved amount of 0 needs no payment.
- **Plan changes (upgrades/downgrades/renewals)** replace the old subscription completely: the new one starts at the moment the payment is verified (or a free change is approved) and ends one billing period later (1 Dec 14:30 + 1 month = 1 Jan 14:30). The old subscription ends at that same moment; its remaining days and its end date are **not** carried over. Students, classes and attendance are never touched. A 1.5 GB plan gives 1.5 GB in total. One open request per school at a time.
- **Payment instructions** (bank / wallet details) are set by the Super Admin under Settings → Payments.
- Photos are resized in the browser and stored in the database (`student_photos`), so no extra file storage service is needed.
- **Student limit**: a plan may limit the number of active students; adding, importing or reactivating beyond it is refused with "Plan limit reached. Please upgrade to add more students."
- **Attendance window** (School → Settings, 12-hour times with AM/PM): scans count from the start time until end + grace (late arrivals stay Present, with their time). After end + grace every scan is refused (School Admin scanner, counter, offline sync) with "Attendance window closed. Please contact the admin to update your attendance manually." Live scans are checked against the server's clock; an offline counter's scan is checked at the moment it was scanned (its clock corrected to the server's). Besides the window, only an inactive subscription refuses scans; storage never does.
- **Counter logins** (role `COUNTER`) belong to one school. They can mark attendance and correct the register for the last 7 days. They can never add or change students. A School Admin can create only counter logins, never other admins (enforced by the database).
- **Offline counter**: every arrival is saved on the computer first (IndexedDB) with its own id and sent when there is internet. Sending it twice changes nothing. Device clocks are corrected, and the window is checked at the **arrival** time, so scans made in time still count when they arrive late. Scans older than 31 days are not applied.
- **Closing a day** (absent marks) is **fully automatic**, no button: after end + grace, students without a mark become absent (`AUTO`) as soon as every counter computer in use has sent its scans, and **at the latest 2 hours later** even if some counters are still offline (`forced`, the missing computers are recorded). Computers not seen for 7 days, or retired ones, don't count. Days where nobody was marked present are treated as holidays and not closed. Runs from the daily Vercel Cron job (`/api/cron/daily`, every school by its own schedule and time zone) and also on counter syncs/heartbeats and School Admin page views. A scan made inside the window always replaces an automatic absent, even when an offline counter sends it after the 2 hours. A manual absent made after the arrival stands. Corrections: register **Edit mode** (School Admin any day, counters the last 7 days), also after a day is closed.
- **The audit log is append-only**: nobody (not even the Super Admin) can delete entries.
- **Deleting a school** (Super Admin → school → Danger zone, confirmed by typing its name) permanently removes it with all its students, attendance, classes, logins, subscriptions, payments, photos, counter data, requests and messages in one transaction. Its audit entries stay (detached from the deleted school) and the deletion itself is logged.
- **Storage is measured on the live database**: PostgreSQL's real table sizes (data + indexes + overhead such as TOAST and free-space maps). A school's part of a table is its share of the rows (photos: their exact bytes). Schools + platform + system always add up to the database size (Super Admin dashboard and Storage page).
- **CNIC / B-Form** (13 digits, saved as `12345-1234567-1`) is required when adding or editing a student and in imports; unique within a school.
- **Student card page** (`/student-card`): shows only an active student whose CNIC **and** date of birth both match (its own database scope), and only what is printed on the card: name, class, roll no., school, father / guardian name, CNIC, guardian phone and the attendance QR code (no database ids). Limits: 15 lookups per network and 5 failed tries per CNIC per hour. The card is portrait ID-1 size (54 × 85.6 mm), front and back.
- **Email**: every email is saved in the outbox and sent by SMTP (e.g. Gmail with an App Password) when `SMTP_USER`/`SMTP_PASS` are set; failed sends are retried by the daily job and from Super Admin → Emails. Approving a payment emails the customer: "Your payment has been approved. Please log in to take the next step."
- **Database roles**: every app transaction runs as the limited role `attendance_runtime` (it can only read and change rows; Row-Level Security always applies) — automatically since migration `20261130090000_tenant_scope_guard`. A separate login role is still recommended; see `docs/deployment.md`.

## Not done yet

- Switching production to the limited database role: a one-time step in the Neon console and Vercel (`docs/deployment.md`).
- `CRON_SECRET` in Vercel, to turn on the daily job (closing finished days, measuring the database).
- Email delivery needs `SMTP_USER` and `SMTP_PASS` in Vercel (see `docs/deployment.md`). Set `APP_URL` (e.g. `https://your-domain.com`) so links inside emails point to the right address.
