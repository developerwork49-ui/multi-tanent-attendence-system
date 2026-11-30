# Deployment (Vercel + Neon)

The app runs on Vercel and uses a Neon PostgreSQL database. Pushing to
`main` on GitHub makes Vercel build and deploy automatically.

## Environment variables (Vercel → Project → Settings → Environment Variables)

| Name | Value | Needed |
| --- | --- | --- |
| `DATABASE_URL` | Neon **pooled** connection string of the **limited login role** (see below). Until you switch, it is the owner's string. | Yes |
| `PLATFORM_TIMEZONE` | e.g. `Asia/Karachi`: time zone for Super Admin pages | Recommended |
| `APP_URL` | e.g. `https://your-domain.com`: used for links inside emails | Recommended |
| `CRON_SECRET` | A long random text (at least 16 characters). Turns on the daily job `/api/cron/daily`, which closes finished school days, measures the database size and retries unsent emails. Vercel sends it automatically. | Recommended |
| `SMTP_USER` | The Gmail address emails are sent from, e.g. `yourplatform@gmail.com` | For email |
| `SMTP_PASS` | That Gmail account's **App Password** (16 letters; see below). Never the normal password. | For email |
| `SMTP_HOST`, `SMTP_PORT` | Only for a provider other than Gmail (defaults `smtp.gmail.com`, `465`) | No |
| `EMAIL_REPLY_TO` | Where customer replies go (default: `SMTP_USER`) | No |

After changing a variable, redeploy (Deployments → ⋯ → Redeploy).

## Database changes (migrations)

Migrations are **not** run by Vercel. Before pushing code that contains a new
folder under `prisma/migrations/`, apply it to Neon from your computer with
the **owner** connection string:

```bash
DATABASE_URL="<owner pooled connection string>" npx prisma migrate deploy
```

Note the time first: Neon can restore the database to any moment (Neon
console → Branches → Restore).

## Switch the app to the limited database role (recommended)

Background (security fix of 2026-11-30): Neon's `neondb_owner` has the
BYPASSRLS attribute, so Row-Level Security did nothing for it and schools
could see each other's data. Since migration
`20261130090000_tenant_scope_guard`, every app transaction switches to the
limited role `attendance_runtime` first (`app_enter_scope()`), and refuses
to run if Row-Level Security could still be bypassed; on top of that the
app adds the school filter to every query itself. Isolation therefore no
longer depends on this step, but a login role that cannot do more than
read and change rows is still the safer setup:

Migration `20261129104500_runtime_role` created the group role
`attendance_runtime`, which may only read and change rows. Row-Level
Security always applies to it, and it cannot change tables.

1. In the Neon console open **SQL Editor** and run (choose your own long
   password, e.g. from a password manager):

   ```sql
   CREATE ROLE attendance_app_user WITH LOGIN PASSWORD 'choose-a-long-random-password' IN ROLE attendance_runtime;
   ```

   Create the role with SQL like this, not with "New role" in the console.
   Console-created roles join `neon_superuser`, which has far more rights.

2. Build the new connection string: take your current pooled
   `DATABASE_URL` and replace `neondb_owner:<old password>` with
   `attendance_app_user:<your new password>`. Keep the host, database name
   and `?sslmode=require…` part exactly as they are.

3. In Vercel, set `DATABASE_URL` to the new string and redeploy.

4. Check: Super Admin → **Database** shows "App database role:
   attendance_runtime · Limited". Sign in as a school and scan once.
   On your computer, `DATABASE_URL="<pooled url>" npm run verify:isolation`
   checks (read-only) that every school sees only its own rows.

Keep the owner string (`neondb_owner`) only on your computer, for
`prisma migrate deploy`. If anything goes wrong, put the old `DATABASE_URL`
back in Vercel and redeploy.

## Counter computers

- The counter works offline only over **https** (Vercel provides it) and
  after it has been opened once with internet.
- In Chrome or Edge, use "Install app" (address bar icon or menu) so the
  counter opens like a normal program.
- If a counter computer is replaced or lost, retire it under School →
  Counter logins → Counter computers, so it doesn't delay closing days.

## Email (Gmail SMTP)

1. Sign in to the Gmail account the platform sends from and turn on
   **2-Step Verification** (Google Account → Security).
2. Open **App passwords** (Google Account → Security → 2-Step
   Verification → App passwords), create one named "Attendance", and copy
   the 16-letter password.
3. In Vercel set `SMTP_USER` = the Gmail address and `SMTP_PASS` = the App
   Password, then redeploy.
4. Check under Super Admin → Emails: it says "Emails are sent from …".
   "Send waiting emails now" sends anything that was queued before.

Gmail sends up to about 500 emails a day. Every email is also kept in the
outbox, so nothing is lost if sending fails; failed emails are retried.

## Student card page

Share the link `https://<your-domain>/student-card` with students. It has
no menu and no links into the app. A student enters their CNIC / B-Form
number and date of birth (both must be saved for them by the school) and
adds a photo, which stays in their browser and is never uploaded.
This page is the only place student ID cards are made: the School Admin
panel has no card pages. "Print card" gives two full-bleed card-sized
pages (54 × 85.6 mm) for a card printer, a print shop or a PDF; "Print on
A4 sheet" is for a normal printer (cut along the rounded dashed lines).
Print at 100% scale ("Actual size").
