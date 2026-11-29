# Deployment (Vercel + Neon)

The app runs on Vercel and uses a Neon PostgreSQL database. Pushing to
`main` on GitHub makes Vercel build and deploy automatically.

## Environment variables (Vercel → Project → Settings → Environment Variables)

| Name | Value | Needed |
| --- | --- | --- |
| `DATABASE_URL` | Neon **pooled** connection string of the **limited login role** (see below). Until you switch, it is the owner's string. | Yes |
| `PLATFORM_TIMEZONE` | e.g. `Asia/Karachi`: time zone for Super Admin pages | Recommended |
| `APP_URL` | e.g. `https://your-domain.com`: used for links inside emails | Recommended |
| `CRON_SECRET` | A long random text (at least 16 characters). Turns on the daily job `/api/cron/daily`, which closes finished school days and measures the database size. Vercel sends it automatically. | Recommended |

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

## Switch the app to the limited database role (do this once)

By default the app connects as `neondb_owner`, the owner of all tables. An
owner can switch Row-Level Security off, so a bug could expose one school's
data to another. Migration `20261129104500_runtime_role` created the group
role `attendance_runtime`, which may only read and change rows. Row-Level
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
   attendance_app_user · Limited". Sign in as a school and scan once.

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

## Email

No email service is connected yet. Every email waits in the outbox (Super
Admin → Emails). Connecting Resend needs a sending domain.
