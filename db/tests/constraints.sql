-- =====================================================================
--  Database safety-rule and Row-Level Security tests.
--  Runs inside a transaction that is ROLLED BACK at the end, so it
--  leaves no data behind. Counts only its own test rows (ids 9001+,
--  'test.%' audit actions), so it is safe to run on a database that
--  already holds real data.
--  Run with:  npm run db:test
-- =====================================================================
\set ON_ERROR_STOP on
\set QUIET on
BEGIN;
\o /dev/null
CREATE TEMP TABLE test_failures (label text);

-- Helper: run a statement that MUST fail, and report PASS/FAIL.
CREATE FUNCTION pg_temp.expect_fail(label text, stmt text) RETURNS void AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
    RAISE WARNING 'FAIL  % (statement was accepted)', label;
    INSERT INTO test_failures VALUES (label);
  EXCEPTION WHEN others THEN
    RAISE NOTICE 'PASS  % -> rejected: %', label, SQLERRM;
  END;
END $$ LANGUAGE plpgsql;

CREATE FUNCTION pg_temp.expect_ok(label text, stmt text) RETURNS void AS $$
BEGIN
  EXECUTE stmt;
  RAISE NOTICE 'PASS  % -> accepted', label;
EXCEPTION WHEN others THEN
  RAISE WARNING 'FAIL  % (rejected: %)', label, SQLERRM;
  INSERT INTO test_failures VALUES (label);
END $$ LANGUAGE plpgsql;

-- Checks that a query returns exactly the expected number.
CREATE FUNCTION pg_temp.expect_count(label text, stmt text, expected bigint) RETURNS void AS $$
DECLARE got bigint;
BEGIN
  EXECUTE stmt INTO got;
  IF got = expected THEN
    RAISE NOTICE 'PASS  % -> %', label, got;
  ELSE
    RAISE WARNING 'FAIL  % (expected %, got %)', label, expected, got;
    INSERT INTO test_failures VALUES (label);
  END IF;
EXCEPTION WHEN others THEN
  RAISE WARNING 'FAIL  % (error: %)', label, SQLERRM;
  INSERT INTO test_failures VALUES (label);
END $$ LANGUAGE plpgsql;

-- Switch the Row-Level Security identity (lasts until the transaction ends).
CREATE FUNCTION pg_temp.act_as(role text, school text DEFAULT '') RETURNS void AS $$
  SELECT set_config('app.role', role, true), set_config('app.school_id', school, true);
$$ LANGUAGE sql;

-- The constraint tests below run with full "system" access.
SELECT pg_temp.act_as('system');

-- ---------- Sample data: two schools ----------
INSERT INTO schools (id, name, slug, timezone, updated_at) VALUES
  (9001, 'Test School A', 'test-school-a', 'Asia/Karachi', now()),
  (9002, 'Test School B', 'test-school-b', 'Asia/Karachi', now());
INSERT INTO class_groups (id, school_id, name, grade, updated_at) VALUES
  (9001, 9001, 'Grade 1', 'Grade 1', now()),
  (9002, 9002, 'Grade 1', 'Grade 1', now());
INSERT INTO students (id, school_id, student_code, full_name, class_group_id, qr_token, updated_at) VALUES
  (9001, 9001, 'A-001', 'Student A', 9001, 'tokenAAAAAAAAAAAAAAAAA', now()),
  (9002, 9002, 'B-001', 'Student B', 9002, 'tokenBBBBBBBBBBBBBBBBBB', now());
INSERT INTO plans (id, name, storage_limit_bytes, price_minor, currency, billing_period, updated_at) VALUES
  (9001, 'Test Plan', 524288000, 250000, 'PKR', 'MONTHLY', now());
\echo '--- Student photos ---'
SELECT pg_temp.expect_fail('Photo of a School B student filed under School A',
  $q$INSERT INTO student_photos (student_id, school_id, content_type, bytes, data) VALUES (9002, 9001, 'image/jpeg', 1, '\xff')$q$);
INSERT INTO student_photos (student_id, school_id, content_type, bytes, data) VALUES
  (9001, 9001, 'image/jpeg', 4, '\xffd8ffe0'),
  (9002, 9002, 'image/jpeg', 4, '\xffd8ffe0');
SELECT pg_temp.expect_fail('Photo must be an image type',
  $q$UPDATE student_photos SET content_type = 'text/html' WHERE student_id = 9001$q$);
SELECT pg_temp.expect_fail('Photo size must match its data',
  $q$UPDATE student_photos SET bytes = 999 WHERE student_id = 9001$q$);

\echo '--- Tenant isolation (cross-school links) ---'
SELECT pg_temp.expect_fail('Attendance for School B student filed under School A',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9002, '2026-11', 9001, '{"24": "P"}', '{}')$q$);
SELECT pg_temp.expect_fail('School A student placed in School B class',
  $q$UPDATE students SET class_group_id = 9002 WHERE id = 9001$q$);
-- (Both schools already have a class named 'Grade 1' in the sample data,
--  which proves the same class name is allowed in different schools.)

\echo '--- Attendance rules (one row per student per month, days in JSON) ---'
SELECT pg_temp.expect_ok('First attendance of the month',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-11', 9001, '{"24": "P"}', '{"24": [1764000000, "qr"]}')$q$);
SELECT pg_temp.expect_fail('A second row for the same student and month',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-11', 9001, '{"25": "A"}', '{}')$q$);
SELECT pg_temp.expect_count('Same student, next day: added to the same month row',
  $q$WITH u AS (UPDATE attendance_months SET days_data = days_data || '{"25": "A"}', days_meta = days_meta || '{"25": [1764090000, "manual"]}' WHERE student_id = 9001 AND month = '2026-11' RETURNING 1) SELECT count(*) FROM u$q$, 1);
SELECT pg_temp.expect_count('One JSON object holds one mark per day',
  $q$SELECT count(*) FROM attendance_months, jsonb_object_keys(days_data) WHERE student_id = 9001 AND month = '2026-11'$q$, 2);
SELECT pg_temp.expect_fail('Month must be YYYY-MM (13th month)',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-13', 9001, '{}', '{}')$q$);
SELECT pg_temp.expect_fail('Month must be YYYY-MM (free text)',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, 'Nov2026', 9001, '{}', '{}')$q$);
SELECT pg_temp.expect_fail('Day 32 does not exist',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-01', 9001, '{"32": "P"}', '{}')$q$);
SELECT pg_temp.expect_fail('Day 0 does not exist',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-01', 9001, '{"0": "P"}', '{}')$q$);
SELECT pg_temp.expect_fail('Day keys are plain numbers (no leading zero)',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-01', 9001, '{"05": "P"}', '{}')$q$);
SELECT pg_temp.expect_fail('A mark is P or A only',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-01', 9001, '{"5": "X"}', '{}')$q$);
SELECT pg_temp.expect_fail('days_data must be a JSON object',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-01', 9001, '["P"]', '{}')$q$);
SELECT pg_temp.expect_fail('days_meta must be a JSON object',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-01', 9001, '{}', '[]')$q$);
SELECT pg_temp.expect_fail('Deleting a student who has attendance history',
  $q$DELETE FROM students WHERE id = 9001$q$);
SELECT pg_temp.expect_fail('Deleting a school that has data',
  $q$DELETE FROM schools WHERE id = 9001$q$);

\echo '--- Students ---'
SELECT pg_temp.expect_fail('Duplicate student code in same school',
  $q$INSERT INTO students (school_id, student_code, full_name, qr_token, updated_at) VALUES (9001, 'A-001', 'Dup', 'tokenCCCCCCCCCCCCCCCCCC', now())$q$);
SELECT pg_temp.expect_ok('Same student code in a different school',
  $q$INSERT INTO students (school_id, student_code, full_name, qr_token, updated_at) VALUES (9002, 'A-001', 'Other', 'tokenDDDDDDDDDDDDDDDDDD', now())$q$);
SELECT pg_temp.expect_fail('Duplicate QR token',
  $q$INSERT INTO students (school_id, student_code, full_name, qr_token, updated_at) VALUES (9001, 'A-002', 'X', 'tokenAAAAAAAAAAAAAAAAA', now())$q$);
SELECT pg_temp.expect_fail('QR token too short (guessable)',
  $q$INSERT INTO students (school_id, student_code, full_name, qr_token, updated_at) VALUES (9001, 'A-003', 'X', 'abc123', now())$q$);
SELECT pg_temp.expect_fail('Photo key without photo size',
  $q$UPDATE students SET photo_key = 'photos/x.jpg' WHERE id = 9001$q$);

\echo '--- Users ---'
SELECT pg_temp.expect_fail('School Admin without a school',
  $q$INSERT INTO users (role, email, full_name, password_hash, updated_at) VALUES ('SCHOOL_ADMIN', 'a@x.com', 'A', 'test-hash', now())$q$);
SELECT pg_temp.expect_fail('Super Admin attached to a school',
  $q$INSERT INTO users (role, school_id, email, full_name, password_hash, updated_at) VALUES ('SUPER_ADMIN', 9001, 'b@x.com', 'B', 'test-hash', now())$q$);
SELECT pg_temp.expect_fail('Email with capital letters',
  $q$INSERT INTO users (role, school_id, email, full_name, password_hash, updated_at) VALUES ('SCHOOL_ADMIN', 9001, 'Ali@X.com', 'C', 'test-hash', now())$q$);
SELECT pg_temp.expect_ok('Two admins for the same school',
  $q$INSERT INTO users (id, role, school_id, email, full_name, password_hash, updated_at) VALUES (9001, 'SCHOOL_ADMIN', 9001, 'one@x.com', 'One', 'test-hash', now()), (9002, 'SCHOOL_ADMIN', 9001, 'two@x.com', 'Two', 'test-hash', now())$q$);

SELECT pg_temp.expect_fail('User without a password hash',
  $q$INSERT INTO users (role, school_id, email, full_name, updated_at) VALUES ('SCHOOL_ADMIN', 9001, 'nopw@x.com', 'N', now())$q$);
SELECT pg_temp.expect_fail('Negative failed-login counter',
  $q$UPDATE users SET failed_login_count = -1 WHERE id = 9001$q$);

\echo '--- Sessions ---'
SELECT pg_temp.expect_ok('Session stored as a 64-char SHA-256 hash',
  $q$INSERT INTO sessions (id, user_id, expires_at) VALUES (repeat('a', 64), 9002, now() + interval '7 days')$q$);
SELECT pg_temp.expect_fail('Session id that is a raw token (not a hash)',
  $q$INSERT INTO sessions (id, user_id, expires_at) VALUES ('raw-cookie-token-value-should-never-be-stored-here-xxxxxxxxxxxxx', 9001, now())$q$);
SELECT pg_temp.expect_ok('Deleting a user removes their sessions automatically',
  $q$DELETE FROM users WHERE id = 9002$q$);
SELECT pg_temp.expect_fail('...and the session is really gone',
  $q$DO $d$ BEGIN IF EXISTS (SELECT 1 FROM sessions WHERE user_id = 9002) THEN RAISE EXCEPTION 'still there'; END IF; RAISE EXCEPTION 'gone (expected)'; END $d$$q$);

\echo '--- Schools, plans, subscriptions, payments ---'
SELECT pg_temp.expect_fail('School slug with spaces/capitals',
  $q$INSERT INTO schools (name, slug, timezone, updated_at) VALUES ('X', 'Bad Slug', 'UTC', now())$q$);
SELECT pg_temp.expect_fail('Plan with zero storage',
  $q$INSERT INTO plans (name, storage_limit_bytes, price_minor, currency, billing_period, updated_at) VALUES ('Zero', 0, 0, 'PKR', 'MONTHLY', now())$q$);
SELECT pg_temp.expect_fail('Invalid currency code',
  $q$INSERT INTO plans (name, storage_limit_bytes, price_minor, currency, billing_period, updated_at) VALUES ('Cur', 1, 0, 'rs', 'MONTHLY', now())$q$);
SELECT pg_temp.expect_ok('First active subscription',
  $q$INSERT INTO subscriptions (id, school_id, plan_id, status, storage_limit_bytes, price_minor, currency, starts_at, ends_at, updated_at) VALUES (9001, 9001, 9001, 'ACTIVE', 524288000, 250000, 'PKR', '2026-11-01', '2026-12-01', now())$q$);
SELECT pg_temp.expect_fail('Second active subscription for same school',
  $q$INSERT INTO subscriptions (school_id, plan_id, status, storage_limit_bytes, price_minor, currency, starts_at, ends_at, updated_at) VALUES (9001, 9001, 'TRIAL', 524288000, 0, 'PKR', '2026-11-01', '2026-12-01', now())$q$);
SELECT pg_temp.expect_ok('Old expired subscription alongside the active one',
  $q$INSERT INTO subscriptions (school_id, plan_id, status, storage_limit_bytes, price_minor, currency, starts_at, ends_at, updated_at) VALUES (9001, 9001, 'EXPIRED', 524288000, 250000, 'PKR', '2026-10-01', '2026-11-01', now())$q$);
SELECT pg_temp.expect_fail('Subscription ending before it starts',
  $q$INSERT INTO subscriptions (school_id, plan_id, status, storage_limit_bytes, price_minor, currency, starts_at, ends_at, updated_at) VALUES (9002, 9001, 'ACTIVE', 1, 0, 'PKR', '2026-12-01', '2026-11-01', now())$q$);
SELECT pg_temp.expect_fail('Payment by School B against School A subscription',
  $q$INSERT INTO payments (school_id, subscription_id, amount_minor, currency, method, paid_on) VALUES (9002, 9001, 1000, 'PKR', 'CASH', '2026-11-24')$q$);
SELECT pg_temp.expect_fail('Zero or negative payment',
  $q$INSERT INTO payments (school_id, amount_minor, currency, method, paid_on) VALUES (9001, 0, 'PKR', 'CASH', '2026-11-24')$q$);
SELECT pg_temp.expect_ok('Valid payment',
  $q$INSERT INTO payments (school_id, subscription_id, amount_minor, currency, method, paid_on) VALUES (9001, 9001, 250000, 'PKR', 'BANK_TRANSFER', '2026-11-24')$q$);


-- =====================================================================
--  ROW-LEVEL SECURITY
--  Sample data now: School A = 9001 (1 student), School B = 9002
--  (2 students), 1 plan, School A has subscriptions/payments.
-- =====================================================================
SELECT pg_temp.act_as('system');
INSERT INTO users (id, role, email, full_name, password_hash, updated_at)
  VALUES (9100, 'SUPER_ADMIN', 'root@x.com', 'Root', 'test-hash', now());
INSERT INTO users (id, role, school_id, email, full_name, password_hash, updated_at)
  VALUES (9200, 'SCHOOL_ADMIN', 9002, 'admin@b.com', 'Admin B', 'test-hash', now());
INSERT INTO sessions (id, user_id, expires_at) VALUES (repeat('b', 64), 9100, now() + interval '1 day');
INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9002, '2026-11', 9002, '{"24": "P"}', '{"24": [1764000000, "qr"]}');
INSERT INTO audit_logs (school_id, action) VALUES (9001, 'test.a'), (9002, 'test.b'), (NULL, 'test.platform');

\echo '--- RLS: no identity declared (must see nothing) ---'
SELECT pg_temp.act_as('');
SELECT pg_temp.expect_count('No identity: schools visible',  'SELECT count(*) FROM schools', 0);
SELECT pg_temp.expect_count('No identity: students visible', 'SELECT count(*) FROM students', 0);
SELECT pg_temp.expect_count('No identity: users visible',    'SELECT count(*) FROM users', 0);
SELECT pg_temp.expect_count('No identity: sessions visible', 'SELECT count(*) FROM sessions', 0);
SELECT pg_temp.expect_count('No identity: audit log visible','SELECT count(*) FROM audit_logs', 0);
SELECT pg_temp.expect_count('No identity: photos visible',  'SELECT count(*) FROM student_photos', 0);
SELECT pg_temp.expect_fail('No identity: insert a student',
  $q$INSERT INTO students (school_id, student_code, full_name, qr_token, updated_at) VALUES (9001, 'N-1', 'X', 'tokenNNNNNNNNNNNNNNNNNN', now())$q$);
SELECT pg_temp.act_as('hacker', '9001');
SELECT pg_temp.expect_count('Made-up role with a school id sees nothing', 'SELECT count(*) FROM students', 0);
SELECT pg_temp.act_as('super_admin', '9001');
SELECT pg_temp.expect_count('super_admin with a school id still sees platform', 'SELECT count(*) FROM schools WHERE id IN (9001, 9002)', 2);

\echo '--- RLS: School Admin of School A ---'
SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_count('Sees only own school row',              'SELECT count(*) FROM schools', 1);
SELECT pg_temp.expect_count('Sees only own students',                'SELECT count(*) FROM students', 1);
SELECT pg_temp.expect_count('Cannot read School B student by id',    'SELECT count(*) FROM students WHERE id = 9002', 0);
SELECT pg_temp.expect_count('Cannot see School B attendance',        'SELECT count(*) FROM attendance_months WHERE school_id = 9002', 0);
SELECT pg_temp.expect_count('Cannot read School B attendance by student', 'SELECT count(*) FROM attendance_months WHERE student_id = 9002', 0);
SELECT pg_temp.expect_count('Sees only own student photos',          'SELECT count(*) FROM student_photos', 1);
SELECT pg_temp.expect_count('Cannot read School B photo',            'SELECT count(*) FROM student_photos WHERE student_id = 9002', 0);
SELECT pg_temp.expect_count('Deleting School B photo changes nothing',
  $q$WITH d AS (DELETE FROM student_photos WHERE student_id = 9002 RETURNING 1) SELECT count(*) FROM d$q$, 0);
SELECT pg_temp.expect_count('Sees only own school''s admins',         'SELECT count(*) FROM users WHERE school_id IS DISTINCT FROM 9001', 0);
SELECT pg_temp.expect_count('Cannot see Super Admin accounts',        $q$SELECT count(*) FROM users WHERE role = 'SUPER_ADMIN'$q$, 0);
SELECT pg_temp.expect_count('Sees own subscriptions only',            'SELECT count(*) FROM subscriptions WHERE school_id <> 9001', 0);
SELECT pg_temp.expect_count('Can read the plan list',                 'SELECT count(*) FROM plans', 1);
SELECT pg_temp.expect_count('Cannot see any login sessions',          'SELECT count(*) FROM sessions', 0);
SELECT pg_temp.expect_count('Audit log: sees only own school entries','SELECT count(*) FROM audit_logs WHERE school_id IS DISTINCT FROM 9001', 0);

SELECT pg_temp.expect_ok('Can add a student to own school',
  $q$INSERT INTO students (school_id, student_code, full_name, qr_token, updated_at) VALUES (9001, 'A-100', 'New', 'tokenEEEEEEEEEEEEEEEEEE', now())$q$);
SELECT pg_temp.expect_ok('Can mark own student''s attendance',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-10', 9001, '{"26": "P"}', '{"26": [1761400000, "qr"]}')$q$);
SELECT pg_temp.expect_fail('Cannot add a student to School B',
  $q$INSERT INTO students (school_id, student_code, full_name, qr_token, updated_at) VALUES (9002, 'B-100', 'Evil', 'tokenFFFFFFFFFFFFFFFFFF', now())$q$);
SELECT pg_temp.expect_fail('Cannot store a photo for School B',
  $q$INSERT INTO student_photos (student_id, school_id, content_type, bytes, data) VALUES (9002, 9002, 'image/png', 1, '\x89')$q$);
SELECT pg_temp.expect_fail('Cannot mark School B attendance',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9002, '2026-10', 9002, '{"26": "P"}', '{}')$q$);
SELECT pg_temp.expect_count('Cannot change School B attendance',
  $q$WITH u AS (UPDATE attendance_months SET days_data = '{"24": "A"}' WHERE student_id = 9002 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_fail('Cannot move own student into School B',
  $q$UPDATE students SET school_id = 9002 WHERE id = 9001$q$);
SELECT pg_temp.expect_count('Renaming a School B student changes nothing',
  $q$WITH u AS (UPDATE students SET full_name = 'Hacked' WHERE id = 9002 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_count('Deleting School B attendance changes nothing',
  $q$WITH d AS (DELETE FROM attendance_months WHERE school_id = 9002 RETURNING 1) SELECT count(*) FROM d$q$, 0);
SELECT pg_temp.expect_count('Cannot edit own school record (read-only)',
  $q$WITH u AS (UPDATE schools SET name = 'Renamed' WHERE id = 9001 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_count('Cannot extend own subscription',
  $q$WITH u AS (UPDATE subscriptions SET ends_at = ends_at + interval '10 years' RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_count('Cannot promote self to Super Admin',
  $q$WITH u AS (UPDATE users SET role = 'SUPER_ADMIN', school_id = NULL WHERE id = 9001 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_count('Cannot change plan prices',
  $q$WITH u AS (UPDATE plans SET price_minor = 0 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_fail('Cannot create a plan',
  $q$INSERT INTO plans (name, storage_limit_bytes, price_minor, currency, billing_period, updated_at) VALUES ('Free', 1, 0, 'PKR', 'YEARLY', now())$q$);
SELECT pg_temp.expect_fail('Cannot record a payment',
  $q$INSERT INTO payments (school_id, amount_minor, currency, method, paid_on) VALUES (9001, 1, 'PKR', 'CASH', '2026-11-24')$q$);
SELECT pg_temp.expect_fail('Cannot create a user',
  $q$INSERT INTO users (role, school_id, email, full_name, password_hash, updated_at) VALUES ('SCHOOL_ADMIN', 9001, 'new@x.com', 'N', 'h', now())$q$);
SELECT pg_temp.expect_fail('Cannot create a login session',
  $q$INSERT INTO sessions (id, user_id, expires_at) VALUES (repeat('c', 64), 9001, now() + interval '1 day')$q$);
SELECT pg_temp.expect_ok('Can write own school audit entry',
  $q$INSERT INTO audit_logs (school_id, action) VALUES (9001, 'test.ok')$q$);
SELECT pg_temp.expect_fail('Cannot write audit entry for School B',
  $q$INSERT INTO audit_logs (school_id, action) VALUES (9002, 'test.fake')$q$);
SELECT pg_temp.expect_fail('Cannot write platform-level audit entry',
  $q$INSERT INTO audit_logs (school_id, action) VALUES (NULL, 'test.fake')$q$);
SELECT pg_temp.expect_count('Cannot edit audit entries',
  $q$WITH u AS (UPDATE audit_logs SET action = 'x' WHERE action LIKE 'test.%' RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_count('Cannot delete audit entries',
  $q$WITH d AS (DELETE FROM audit_logs WHERE action LIKE 'test.%' RETURNING 1) SELECT count(*) FROM d$q$, 0);

\echo '--- RLS: School Admin of School B (mirror check) ---'
SELECT pg_temp.act_as('school_admin', '9002');
SELECT pg_temp.expect_count('School B sees its 2 students, not A''s', 'SELECT count(*) FROM students', 2);
SELECT pg_temp.expect_count('School B cannot see A''s new student', $q$SELECT count(*) FROM students WHERE student_code = 'A-100'$q$, 0);
SELECT pg_temp.expect_count('School B data untouched by A''s attempts', $q$SELECT count(*) FROM students WHERE full_name = 'Hacked'$q$, 0);

\echo '--- RLS: Super Admin ---'
SELECT pg_temp.act_as('super_admin');
SELECT pg_temp.expect_count('Sees all (test) schools',    'SELECT count(*) FROM schools WHERE id IN (9001, 9002)', 2);
SELECT pg_temp.expect_count('Sees all (test) students',   'SELECT count(*) FROM students WHERE school_id IN (9001, 9002)', 4);
SELECT pg_temp.expect_ok('Can edit a school',             $q$UPDATE schools SET name = 'Renamed A' WHERE id = 9001$q$);
SELECT pg_temp.expect_ok('Can create a plan',
  $q$INSERT INTO plans (name, storage_limit_bytes, price_minor, currency, billing_period, updated_at) VALUES ('Gold', 1073741824, 500000, 'PKR', 'YEARLY', now())$q$);
SELECT pg_temp.expect_count('Cannot see any login sessions', 'SELECT count(*) FROM sessions', 0);
SELECT pg_temp.expect_count('Reads all (test) audit entries, any school', $q$SELECT count(*) FROM audit_logs WHERE action LIKE 'test.%'$q$, 4);
SELECT pg_temp.expect_count('Cannot edit audit entries',
  $q$WITH u AS (UPDATE audit_logs SET action = 'x' WHERE action LIKE 'test.%' RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_count('Cannot delete audit entries',
  $q$WITH d AS (DELETE FROM audit_logs WHERE action LIKE 'test.%' RETURNING 1) SELECT count(*) FROM d$q$, 0);

\echo '--- Platform settings and notifications ---'
SELECT pg_temp.act_as('system');
INSERT INTO users (id, role, school_id, email, full_name, password_hash, updated_at) VALUES
  (9003, 'SCHOOL_ADMIN', 9002, 'b-admin@x.com', 'B Admin', 'test-hash', now());
INSERT INTO notifications (id, school_id, title, body) VALUES
  (9001, NULL, 'To all', 'Hello everyone'),
  (9002, 9001, 'To A',   'Only for A'),
  (9003, 9002, 'To B',   'Only for B');
SELECT pg_temp.expect_fail('Second settings row',
  $q$INSERT INTO platform_settings (id, updated_at) VALUES (2, now())$q$);
SELECT pg_temp.expect_fail('Blank platform name',
  $q$UPDATE platform_settings SET platform_name = '  ' WHERE id = 1$q$);
SELECT pg_temp.expect_fail('Notification without a title',
  $q$INSERT INTO notifications (title, body) VALUES (' ', 'x')$q$);
SELECT pg_temp.expect_fail('Read receipt linking a School A admin to School B',
  $q$INSERT INTO notification_reads (notification_id, user_id, school_id) VALUES (9001, 9001, 9002)$q$);

SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_count('School can read the settings',           'SELECT count(*) FROM platform_settings', 1);
SELECT pg_temp.expect_count('School cannot change the settings',
  $q$WITH u AS (UPDATE platform_settings SET platform_name = 'Hacked' RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_count('School A sees "all" + its own notifications', 'SELECT count(*) FROM notifications WHERE id IN (9001, 9002, 9003)', 2);
SELECT pg_temp.expect_count('School A cannot see School B''s notification', 'SELECT count(*) FROM notifications WHERE id = 9003', 0);
SELECT pg_temp.expect_fail('School cannot send a notification',
  $q$INSERT INTO notifications (school_id, title, body) VALUES (9001, 'Fake', 'x')$q$);
SELECT pg_temp.expect_count('School cannot delete a notification',
  $q$WITH d AS (DELETE FROM notifications WHERE id IN (9001, 9002) RETURNING 1) SELECT count(*) FROM d$q$, 0);
SELECT pg_temp.expect_ok('School A admin marks a notification read',
  $q$INSERT INTO notification_reads (notification_id, user_id, school_id) VALUES (9002, 9001, 9001)$q$);
SELECT pg_temp.expect_fail('Cannot mark School B''s notification read',
  $q$INSERT INTO notification_reads (notification_id, user_id, school_id) VALUES (9003, 9001, 9001)$q$);
SELECT pg_temp.expect_fail('Cannot write a read receipt for School B',
  $q$INSERT INTO notification_reads (notification_id, user_id, school_id) VALUES (9001, 9003, 9002)$q$);

SELECT pg_temp.act_as('school_admin', '9002');
SELECT pg_temp.expect_count('School B cannot see A''s read receipts', 'SELECT count(*) FROM notification_reads', 0);

SELECT pg_temp.act_as('super_admin');
SELECT pg_temp.expect_ok('Super Admin changes the settings',
  $q$UPDATE platform_settings SET support_email = 'help@x.com' WHERE id = 1$q$);
SELECT pg_temp.expect_count('Super Admin sees all notifications', 'SELECT count(*) FROM notifications WHERE id IN (9001, 9002, 9003)', 3);
SELECT pg_temp.expect_count('Super Admin sees School A''s read receipt', 'SELECT count(*) FROM notification_reads WHERE notification_id = 9002', 1);
SELECT pg_temp.expect_ok('Super Admin deletes a notification', 'DELETE FROM notifications WHERE id = 9002');
SELECT pg_temp.expect_count('...and its read receipts go with it', 'SELECT count(*) FROM notification_reads WHERE notification_id = 9002', 0);

SELECT pg_temp.act_as('');
SELECT pg_temp.expect_count('No identity: settings invisible',      'SELECT count(*) FROM platform_settings', 0);
SELECT pg_temp.expect_count('No identity: notifications invisible', 'SELECT count(*) FROM notifications', 0);

\echo '--- RLS: internal system scope ---'
SELECT pg_temp.act_as('system');
SELECT pg_temp.expect_count('System can read sessions (for login checks)', $q$SELECT count(*) FROM sessions WHERE id = repeat('b', 64)$q$, 1);
SELECT pg_temp.expect_count('Even system cannot delete audit entries',
  $q$WITH d AS (DELETE FROM audit_logs WHERE action LIKE 'test.%' RETURNING 1) SELECT count(*) FROM d$q$, 0);

\echo '--- Phase 15: plans, requests, contact messages, outbox ---'
SELECT pg_temp.act_as('system');
INSERT INTO plans (id, name, storage_limit_bytes, price_minor, currency, billing_period, student_limit, features, is_active, updated_at) VALUES
  (9002, 'Test Retired Plan', 1048576, 100000, 'PKR', 'MONTHLY', 100, ARRAY['Old feature'], false, now());
SELECT pg_temp.expect_fail('Plan student limit of 0',
  $q$UPDATE plans SET student_limit = 0 WHERE id = 9001$q$);
SELECT pg_temp.expect_fail('Plan with 21 features',
  $q$UPDATE plans SET features = array_fill('x'::varchar, ARRAY[21]) WHERE id = 9001$q$);
SELECT pg_temp.expect_fail('Plan features set to NULL',
  $q$UPDATE plans SET features = NULL WHERE id = 9001$q$);
SELECT pg_temp.expect_fail('Request email with capitals',
  $q$INSERT INTO subscription_requests (type, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES ('NEW_SCHOOL', 9001, 'S', 'C', 'Boss@X.com', '0300', repeat('d', 64), now())$q$);
SELECT pg_temp.expect_fail('Request token that is not a SHA-256 hash',
  $q$INSERT INTO subscription_requests (type, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES ('NEW_SCHOOL', 9001, 'S', 'C', 'b@x.com', '0300', repeat('z', 64), now())$q$);
SELECT pg_temp.expect_fail('Upgrade request without a school',
  $q$INSERT INTO subscription_requests (type, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES ('UPGRADE', 9001, 'S', 'C', 'b@x.com', '0300', repeat('d', 64), now())$q$);
-- A request (made by the system) for the retired plan, token hash 'e...e'.
INSERT INTO subscription_requests (id, type, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
  VALUES (9001, 'NEW_SCHOOL', 9002, 'Old School', 'C', 'old@x.com', '0300', repeat('e', 64), now());

\echo '--- RLS: public website (anonymous visitors) ---'
SELECT pg_temp.act_as('public');
SELECT set_config('app.request_token_hash', '', true);
SELECT pg_temp.expect_count('Public sees active plans only',           'SELECT count(*) FROM plans WHERE id IN (9001, 9002)', 1);
SELECT pg_temp.expect_count('Public sees no schools',                  'SELECT count(*) FROM schools', 0);
SELECT pg_temp.expect_count('Public sees no users',                    'SELECT count(*) FROM users', 0);
SELECT pg_temp.expect_count('Public sees no students',                 'SELECT count(*) FROM students', 0);
SELECT pg_temp.expect_count('Public sees no subscriptions',            'SELECT count(*) FROM subscriptions', 0);
SELECT pg_temp.expect_count('Public sees no sessions',                 'SELECT count(*) FROM sessions', 0);
SELECT pg_temp.expect_count('Public sees no requests without a token', 'SELECT count(*) FROM subscription_requests', 0);
SELECT pg_temp.expect_ok('Public sends a request for an active plan',
  $q$INSERT INTO subscription_requests (id, type, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES (9002, 'NEW_SCHOOL', 9001, 'New School', 'C', 'new@x.com', '0300', repeat('f', 64), now())$q$);
SELECT pg_temp.expect_fail('Public request for a retired plan',
  $q$INSERT INTO subscription_requests (type, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES ('NEW_SCHOOL', 9002, 'S', 'C', 'p1@x.com', '0300', repeat('1', 64), now())$q$);
SELECT pg_temp.expect_fail('Public request that is already approved',
  $q$INSERT INTO subscription_requests (type, status, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES ('NEW_SCHOOL', 'AWAITING_PAYMENT', 9001, 'S', 'C', 'p2@x.com', '0300', repeat('2', 64), now())$q$);
SELECT pg_temp.expect_fail('Public request linked to an existing school',
  $q$INSERT INTO subscription_requests (type, school_id, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES ('NEW_SCHOOL', 9001, 9001, 'S', 'C', 'p3@x.com', '0300', repeat('3', 64), now())$q$);
SELECT pg_temp.expect_fail('Public request choosing its own approved plan',
  $q$INSERT INTO subscription_requests (type, requested_plan_id, approved_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES ('NEW_SCHOOL', 9001, 9001, 'S', 'C', 'p4@x.com', '0300', repeat('4', 64), now())$q$);
SELECT pg_temp.expect_count('Public cannot change a request',
  $q$WITH u AS (UPDATE subscription_requests SET status = 'COMPLETED' WHERE id = 9002 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_count('Public cannot delete a request',
  $q$WITH d AS (DELETE FROM subscription_requests WHERE id = 9002 RETURNING 1) SELECT count(*) FROM d$q$, 0);
SELECT set_config('app.request_token_hash', repeat('f', 64), true);
SELECT pg_temp.expect_count('With its token: sees that one request', 'SELECT count(*) FROM subscription_requests', 1);
SELECT pg_temp.expect_count('...and still only active plans',         'SELECT count(*) FROM plans WHERE id IN (9001, 9002)', 1);
SELECT set_config('app.request_token_hash', repeat('e', 64), true);
SELECT pg_temp.expect_count('Other token: sees only that request',     'SELECT count(*) FROM subscription_requests WHERE id = 9001', 1);
SELECT pg_temp.expect_count('Token holder sees the retired plan of their request', 'SELECT count(*) FROM plans WHERE id = 9002', 1);
SELECT set_config('app.request_token_hash', repeat('0', 64), true);
SELECT pg_temp.expect_count('Unknown token: sees nothing',             'SELECT count(*) FROM subscription_requests', 0);
SELECT set_config('app.request_token_hash', '', true);
SELECT pg_temp.expect_ok('Public sends a contact message',
  $q$INSERT INTO contact_messages (id, name, email, message) VALUES ('00000000-0000-0000-0000-000000009001', 'Visitor', 'v@x.com', 'Hello there')$q$);
SELECT pg_temp.expect_count('Public cannot read contact messages', 'SELECT count(*) FROM contact_messages', 0);
SELECT pg_temp.expect_fail('Public cannot mark its message handled',
  $q$INSERT INTO contact_messages (id, name, email, message, is_handled) VALUES ('00000000-0000-0000-0000-000000009002', 'V', 'v@x.com', 'Hello there', true)$q$);
SELECT pg_temp.expect_fail('Public cannot queue an email',
  $q$INSERT INTO email_outbox (to_address, subject, body, kind) VALUES ('a@x.com', 's', 'b', 'k')$q$);
SELECT pg_temp.expect_count('Public cannot read the outbox', 'SELECT count(*) FROM email_outbox', 0);
SELECT pg_temp.expect_fail('Public cannot write the audit log',
  $q$INSERT INTO audit_logs (action) VALUES ('test.public')$q$);

\echo '--- RLS: School Admin cannot see platform requests ---'
SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_count('School Admin sees no requests',         'SELECT count(*) FROM subscription_requests', 0);
SELECT pg_temp.expect_count('School Admin sees no contact messages', 'SELECT count(*) FROM contact_messages', 0);
SELECT pg_temp.expect_count('School Admin sees no outbox',           'SELECT count(*) FROM email_outbox', 0);

\echo '--- Super Admin and system: requests, messages, outbox ---'
SELECT pg_temp.act_as('super_admin');
SELECT pg_temp.expect_count('Super Admin sees both test requests', 'SELECT count(*) FROM subscription_requests WHERE id IN (9001, 9002)', 2);
SELECT pg_temp.expect_count('Super Admin sees the contact message', $q$SELECT count(*) FROM contact_messages WHERE email = 'v@x.com'$q$, 1);
SELECT pg_temp.act_as('system');
SELECT pg_temp.expect_ok('System queues an email for a request',
  $q$INSERT INTO email_outbox (to_address, subject, body, kind, request_id) VALUES ('new@x.com', 's', 'b', 'request.received', 9002)$q$);
SELECT pg_temp.expect_fail('Outbox address with capitals',
  $q$INSERT INTO email_outbox (to_address, subject, body, kind) VALUES ('A@X.com', 's', 'b', 'k')$q$);

\echo '--- Phase 16: approval, payments, upgrades ---'
SELECT pg_temp.act_as('system');
SELECT set_config('app.request_token_hash', '', true);
SELECT pg_temp.expect_fail('Approved request without plan and amount',
  $q$UPDATE subscription_requests SET status = 'AWAITING_PAYMENT' WHERE id = 9002$q$);
SELECT pg_temp.expect_fail('Completed request without school and subscription',
  $q$UPDATE subscription_requests SET status = 'COMPLETED', approved_plan_id = 9001, amount_due_minor = 1, currency = 'PKR', reviewed_at = now() WHERE id = 9002$q$);
SELECT pg_temp.expect_ok('System approves request 9002',
  $q$UPDATE subscription_requests SET status = 'AWAITING_PAYMENT', approved_plan_id = 9001, amount_due_minor = 250000, currency = 'PKR', reviewed_at = now() WHERE id = 9002$q$);
SELECT pg_temp.expect_ok('Upgrade request for School A',
  $q$INSERT INTO subscription_requests (id, type, school_id, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES (9003, 'UPGRADE', 9001, 9001, 'Test School A', 'A', 'a@x.com', '0300', repeat('a', 64), now())$q$);
SELECT pg_temp.expect_fail('Second open request for the same school',
  $q$INSERT INTO subscription_requests (type, school_id, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES ('UPGRADE', 9001, 9001, 'Test School A', 'A', 'a@x.com', '0300', repeat('b', 64), now())$q$);
SELECT pg_temp.expect_fail('Payment proof that is not an image or PDF',
  $q$INSERT INTO payment_submissions (request_id, amount_minor, currency, method, reference, paid_on, proof_content_type, proof_bytes, proof_data)
     VALUES (9002, 100, 'PKR', 'BANK_TRANSFER', 'R', '2026-11-01', 'text/html', 4, '\x3c68313e')$q$);
SELECT pg_temp.expect_fail('Payment proof size that does not match the file',
  $q$INSERT INTO payment_submissions (request_id, amount_minor, currency, method, reference, paid_on, proof_content_type, proof_bytes, proof_data)
     VALUES (9002, 100, 'PKR', 'BANK_TRANSFER', 'R', '2026-11-01', 'image/png', 99, '\x89504e47')$q$);
SELECT pg_temp.expect_fail('Payment proof file without its size and type',
  $q$INSERT INTO payment_submissions (request_id, amount_minor, currency, method, reference, paid_on, proof_data)
     VALUES (9002, 100, 'PKR', 'BANK_TRANSFER', 'R', '2026-11-01', '\x89504e47')$q$);
SELECT pg_temp.expect_fail('Zero payment amount',
  $q$INSERT INTO payment_submissions (request_id, amount_minor, currency, method, reference, paid_on) VALUES (9002, 0, 'PKR', 'CASH', 'R', '2026-11-01')$q$);
SELECT pg_temp.expect_fail('Approved submission without a ledger payment',
  $q$INSERT INTO payment_submissions (request_id, amount_minor, currency, method, reference, paid_on, status, reviewed_at) VALUES (9002, 1, 'PKR', 'CASH', 'R', '2026-11-01', 'APPROVED', now())$q$);
SELECT pg_temp.expect_fail('Submission filed under another school than its request',
  $q$INSERT INTO payment_submissions (request_id, school_id, amount_minor, currency, method, reference, paid_on) VALUES (9003, 9002, 1, 'PKR', 'CASH', 'R', '2026-11-01')$q$);

\echo '--- RLS: customer paying through the status link ---'
SELECT pg_temp.act_as('public');
SELECT set_config('app.request_token_hash', repeat('f', 64), true);
SELECT pg_temp.expect_ok('Customer sends payment for their approved request',
  $q$INSERT INTO payment_submissions (id, request_id, amount_minor, currency, method, reference, paid_on) VALUES (9001, 9002, 250000, 'PKR', 'BANK_TRANSFER', 'TX-1', '2026-11-01')$q$);
SELECT pg_temp.expect_fail('Second payment waiting for verification',
  $q$INSERT INTO payment_submissions (request_id, amount_minor, currency, method, reference, paid_on) VALUES (9002, 1, 'PKR', 'BANK_TRANSFER', 'TX-2', '2026-11-01')$q$);
SELECT pg_temp.expect_count('Customer sees their own payment', 'SELECT count(*) FROM payment_submissions', 1);
SELECT pg_temp.expect_fail('Customer pays for a request that is not approved',
  $q$INSERT INTO payment_submissions (request_id, amount_minor, currency, method, reference, paid_on) VALUES (9001, 1, 'PKR', 'CASH', 'R', '2026-11-01')$q$);
SELECT pg_temp.expect_fail('Customer pays for a school''s upgrade',
  $q$INSERT INTO payment_submissions (request_id, school_id, amount_minor, currency, method, reference, paid_on) VALUES (9003, 9001, 1, 'PKR', 'CASH', 'R', '2026-11-01')$q$);
SELECT pg_temp.expect_count('Customer cannot approve their own payment',
  $q$WITH u AS (UPDATE payment_submissions SET status = 'APPROVED' WHERE id = 9001 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT set_config('app.request_token_hash', repeat('e', 64), true);
SELECT pg_temp.expect_count('Other token: sees no payments', 'SELECT count(*) FROM payment_submissions', 0);
SELECT set_config('app.request_token_hash', '', true);

\echo '--- RLS: School Admin plan changes ---'
SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_count('School A sees its own request only', 'SELECT count(*) FROM subscription_requests', 1);
SELECT pg_temp.expect_count('School A cannot see new-school payments', 'SELECT count(*) FROM payment_submissions', 0);
SELECT pg_temp.expect_fail('School A asks for an upgrade for School B',
  $q$INSERT INTO subscription_requests (type, school_id, requested_plan_id, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES ('UPGRADE', 9002, 9001, 'B', 'A', 'a@x.com', '0300', repeat('c', 64), now())$q$);
SELECT pg_temp.expect_fail('School A creates an already-approved request',
  $q$INSERT INTO subscription_requests (type, status, school_id, requested_plan_id, approved_plan_id, amount_due_minor, currency, reviewed_at, school_name, contact_name, email, phone, status_token_hash, updated_at)
     VALUES ('UPGRADE', 'AWAITING_PAYMENT', 9001, 9001, 9001, 0, 'PKR', now(), 'A', 'A', 'a@x.com', '0300', repeat('c', 64), now())$q$);
SELECT pg_temp.expect_fail('School A pays before approval',
  $q$INSERT INTO payment_submissions (request_id, school_id, amount_minor, currency, method, reference, paid_on) VALUES (9003, 9001, 1, 'PKR', 'CASH', 'R', '2026-11-01')$q$);
SELECT pg_temp.expect_count('School A cannot approve its own request',
  $q$WITH u AS (UPDATE subscription_requests SET status = 'COMPLETED' WHERE id = 9003 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.act_as('system');
UPDATE subscription_requests SET status = 'AWAITING_PAYMENT', approved_plan_id = 9001, amount_due_minor = 250000, currency = 'PKR', reviewed_at = now() WHERE id = 9003;
SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_ok('School A pays for its approved upgrade',
  $q$INSERT INTO payment_submissions (id, request_id, school_id, amount_minor, currency, method, reference, paid_on) VALUES (9002, 9003, 9001, 250000, 'PKR', 'ONLINE', 'TX-3', '2026-11-01')$q$);
SELECT pg_temp.act_as('school_admin', '9002');
SELECT pg_temp.expect_count('School B sees none of School A''s requests or payments',
  'SELECT (SELECT count(*) FROM subscription_requests) + (SELECT count(*) FROM payment_submissions)', 0);
SELECT pg_temp.act_as('super_admin');
SELECT pg_temp.expect_count('Super Admin sees all test payments', 'SELECT count(*) FROM payment_submissions WHERE id IN (9001, 9002)', 2);

\echo '--- Phase 18: classes and sections, roll numbers, school settings ---'
SELECT pg_temp.act_as('system');
SELECT pg_temp.expect_ok('Section A of Grade 1',
  $q$INSERT INTO class_groups (id, school_id, name, grade, section, updated_at) VALUES (9003, 9001, 'Grade 1 - A', 'Grade 1', 'A', now())$q$);
SELECT pg_temp.expect_fail('Class name that does not match grade + section',
  $q$INSERT INTO class_groups (school_id, name, grade, section, updated_at) VALUES (9001, 'Grade 1 - B', 'Grade 1', 'C', now())$q$);
SELECT pg_temp.expect_fail('Empty section name',
  $q$INSERT INTO class_groups (school_id, name, grade, section, updated_at) VALUES (9001, 'Grade 2 - ', 'Grade 2', '', now())$q$);
UPDATE students SET class_group_id = 9003, roll_no = '7' WHERE id = 9001;
SELECT pg_temp.expect_fail('Same roll number twice in one section',
  $q$INSERT INTO students (school_id, student_code, full_name, class_group_id, roll_no, qr_token, updated_at) VALUES (9001, 'A-RN', 'Roll Clash', 9003, '7', 'tokenRRRRRRRRRRRRRRRRRR', now())$q$);
SELECT pg_temp.expect_ok('Same roll number in another section is fine',
  $q$INSERT INTO students (school_id, student_code, full_name, class_group_id, roll_no, qr_token, updated_at) VALUES (9001, 'A-RN2', 'Roll Elsewhere', 9001, '7', 'tokenSSSSSSSSSSSSSSSSSS', now())$q$);
SELECT pg_temp.expect_fail('Attendance window ending before it starts',
  $q$INSERT INTO school_settings (school_id, attendance_start_minute, attendance_end_minute, updated_at) VALUES (9001, 540, 480, now())$q$);
SELECT pg_temp.expect_fail('Attendance window with only a start time',
  $q$INSERT INTO school_settings (school_id, attendance_start_minute, updated_at) VALUES (9001, 480, now())$q$);
SELECT pg_temp.expect_fail('No school days at all',
  $q$INSERT INTO school_settings (school_id, working_days, updated_at) VALUES (9001, 0, now())$q$);
INSERT INTO school_settings (school_id, attendance_start_minute, attendance_end_minute, updated_at) VALUES (9002, 480, 540, now());

\echo '--- RLS: school settings ---'
SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_count('School A cannot see School B settings', 'SELECT count(*) FROM school_settings', 0);
SELECT pg_temp.expect_ok('School A saves its own schedule',
  $q$INSERT INTO school_settings (school_id, attendance_start_minute, attendance_end_minute, updated_at) VALUES (9001, 480, 540, now())$q$);
SELECT pg_temp.expect_fail('School A writes School B settings',
  $q$INSERT INTO school_settings (school_id, updated_at) VALUES (9002, now()) ON CONFLICT (school_id) DO UPDATE SET grace_minutes = 0$q$);
SELECT pg_temp.expect_count('School A cannot change School B schedule',
  $q$WITH u AS (UPDATE school_settings SET grace_minutes = 0 WHERE school_id = 9002 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.act_as('public');
SELECT pg_temp.expect_count('Public sees no settings', 'SELECT count(*) FROM school_settings', 0);

\echo '--- Phase 19: counter logins and the counter role ---'
SELECT pg_temp.act_as('system');
SELECT pg_temp.expect_fail('Counter login without a school',
  $q$INSERT INTO users (role, email, full_name, password_hash, updated_at) VALUES ('COUNTER', 'nocounter@x.com', 'C', 'h', now())$q$);
INSERT INTO users (id, role, school_id, email, full_name, password_hash, updated_at) VALUES (9300, 'COUNTER', 9001, 'counter@a.com', 'Counter A', 'h', now());

SELECT pg_temp.act_as('counter', '9001');
SELECT pg_temp.expect_count('Counter sees only own school''s students', 'SELECT count(*) FROM students WHERE school_id <> 9001', 0);
SELECT pg_temp.expect_count('Counter sees own school''s students', 'SELECT count(*) FROM students WHERE school_id = 9001', 3);
SELECT pg_temp.expect_count('Counter sees only its own school row', 'SELECT count(*) FROM schools', 1);
SELECT pg_temp.expect_fail('Counter cannot add a student',
  $q$INSERT INTO students (school_id, student_code, full_name, qr_token, updated_at) VALUES (9001, 'C-1', 'X', 'tokenCCCCCCCCCCCCCCCCCC', now())$q$);
SELECT pg_temp.expect_count('Counter cannot rename a student',
  $q$WITH u AS (UPDATE students SET full_name = 'Hacked' WHERE id = 9001 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_count('Counter cannot delete a student',
  $q$WITH d AS (DELETE FROM students WHERE id = 9001 RETURNING 1) SELECT count(*) FROM d$q$, 0);
SELECT pg_temp.expect_ok('Counter marks own student present',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-09', 9001, '{"20": "P"}', '{"20": [1758340000, "qr"]}')$q$);
SELECT pg_temp.expect_count('Counter corrects own attendance',
  $q$WITH u AS (UPDATE attendance_months SET days_data = days_data || '{"20": "A"}' WHERE student_id = 9001 AND month = '2026-09' RETURNING 1) SELECT count(*) FROM u$q$, 1);
SELECT pg_temp.expect_fail('Counter marks a School B student',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9002, '2026-09', 9002, '{"25": "P"}', '{}')$q$);
SELECT pg_temp.expect_count('Counter sees no School B attendance', 'SELECT count(*) FROM attendance_months WHERE school_id = 9002', 0);
SELECT pg_temp.expect_count('Counter sees no users, payments or requests',
  'SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM payments) + (SELECT count(*) FROM subscription_requests)', 0);
SELECT pg_temp.expect_count('Counter reads only its own school''s subscriptions (to know if attendance is allowed)',
  'SELECT count(*) FROM subscriptions WHERE school_id <> 9001', 0);
SELECT pg_temp.expect_count('Counter cannot extend a subscription',
  $q$WITH u AS (UPDATE subscriptions SET ends_at = ends_at + interval '10 years' RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_fail('Counter cannot create a subscription',
  $q$INSERT INTO subscriptions (school_id, plan_id, status, storage_limit_bytes, price_minor, currency, starts_at, ends_at, updated_at) VALUES (9001, 9001, 'TRIAL', 1, 0, 'PKR', now(), now() + interval '1 year', now())$q$);
SELECT pg_temp.expect_count('Counter cannot change school settings',
  $q$WITH u AS (UPDATE school_settings SET grace_minutes = 0 RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_ok('Counter writes an audit entry for its school', $q$INSERT INTO audit_logs (school_id, action) VALUES (9001, 'test.counter')$q$);
SELECT pg_temp.expect_fail('Counter writes an audit entry for School B', $q$INSERT INTO audit_logs (school_id, action) VALUES (9002, 'test.counter')$q$);
SELECT pg_temp.expect_count('Counter cannot read the audit log', 'SELECT count(*) FROM audit_logs', 0);

\echo '--- RLS: School Admin manages counter logins only ---'
SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_ok('School A adds a counter login',
  $q$INSERT INTO users (role, school_id, email, full_name, password_hash, updated_at) VALUES ('COUNTER', 9001, 'counter2@a.com', 'Counter 2', 'h', now())$q$);
SELECT pg_temp.expect_fail('School A adds another School Admin',
  $q$INSERT INTO users (role, school_id, email, full_name, password_hash, updated_at) VALUES ('SCHOOL_ADMIN', 9001, 'admin2@a.com', 'Admin 2', 'h', now())$q$);
SELECT pg_temp.expect_fail('School A adds a counter for School B',
  $q$INSERT INTO users (role, school_id, email, full_name, password_hash, updated_at) VALUES ('COUNTER', 9002, 'counter@b.com', 'C', 'h', now())$q$);
SELECT pg_temp.expect_count('School A disables its counter', $q$WITH u AS (UPDATE users SET is_active = false WHERE id = 9300 RETURNING 1) SELECT count(*) FROM u$q$, 1);
SELECT pg_temp.expect_fail('School A turns a counter into an admin', $q$UPDATE users SET role = 'SCHOOL_ADMIN' WHERE id = 9300$q$);
SELECT pg_temp.expect_count('School A cannot change School B''s admin', $q$WITH u AS (UPDATE users SET full_name = 'X' WHERE id = 9200 RETURNING 1) SELECT count(*) FROM u$q$, 0);

\echo '--- Phase 20: counter devices and the append-only scan log ---'
SELECT pg_temp.act_as('counter', '9001');
SELECT pg_temp.expect_ok('Counter registers a device',
  $q$INSERT INTO counter_devices (id, school_id, label) VALUES ('00000000-0000-4000-8000-0000000000a1', 9001, 'Gate PC')$q$);
SELECT pg_temp.expect_fail('Counter registers a device for School B',
  $q$INSERT INTO counter_devices (id, school_id, label) VALUES ('00000000-0000-4000-8000-0000000000a2', 9002, 'X')$q$);
SELECT pg_temp.expect_fail('Device without a label',
  $q$INSERT INTO counter_devices (id, school_id, label) VALUES ('00000000-0000-4000-8000-0000000000a3', 9001, '')$q$);
SELECT pg_temp.expect_fail('Negative waiting scans',
  $q$UPDATE counter_devices SET pending_count = -1 WHERE id = '00000000-0000-4000-8000-0000000000a1'$q$);
SELECT pg_temp.expect_ok('Counter logs a scan',
  $q$INSERT INTO scan_events (id, school_id, device_id, kind, scanned_at, date, result) VALUES ('00000000-0000-4000-8000-0000000000e1', 9001, '00000000-0000-4000-8000-0000000000a1', 'scan', now(), '2026-11-20', 'ok')$q$);
SELECT pg_temp.expect_fail('Same scan id twice',
  $q$INSERT INTO scan_events (id, school_id, device_id, kind, scanned_at, date, result) VALUES ('00000000-0000-4000-8000-0000000000e1', 9001, '00000000-0000-4000-8000-0000000000a1', 'scan', now(), '2026-11-20', 'ok')$q$);
SELECT pg_temp.expect_fail('Scan with an unknown outcome',
  $q$INSERT INTO scan_events (id, school_id, device_id, kind, scanned_at, date, result) VALUES ('00000000-0000-4000-8000-0000000000e2', 9001, '00000000-0000-4000-8000-0000000000a1', 'scan', now(), '2026-11-20', 'great')$q$);
SELECT pg_temp.expect_count('Counter cannot change a logged scan',
  $q$WITH u AS (UPDATE scan_events SET result = 'unknown' RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT pg_temp.expect_count('Counter cannot delete a logged scan',
  $q$WITH d AS (DELETE FROM scan_events RETURNING 1) SELECT count(*) FROM d$q$, 0);

SELECT pg_temp.act_as('system');
INSERT INTO counter_devices (id, school_id, label) VALUES ('00000000-0000-4000-8000-0000000000b1', 9002, 'B PC');
INSERT INTO scan_events (id, school_id, device_id, kind, scanned_at, date, result) VALUES ('00000000-0000-4000-8000-0000000000f1', 9002, '00000000-0000-4000-8000-0000000000b1', 'scan', now(), '2026-11-20', 'ok');

SELECT pg_temp.act_as('counter', '9001');
SELECT pg_temp.expect_count('Counter sees no School B devices or scans',
  'SELECT (SELECT count(*) FROM counter_devices WHERE school_id = 9002) + (SELECT count(*) FROM scan_events WHERE school_id = 9002)', 0);
SELECT pg_temp.expect_fail('Counter logs a scan on School B''s device',
  $q$INSERT INTO scan_events (id, school_id, device_id, kind, scanned_at, date, result) VALUES ('00000000-0000-4000-8000-0000000000e3', 9001, '00000000-0000-4000-8000-0000000000b1', 'scan', now(), '2026-11-20', 'ok')$q$);
SELECT pg_temp.expect_count('Counter cannot take over School B''s device',
  $q$WITH u AS (UPDATE counter_devices SET label = 'Mine' WHERE id = '00000000-0000-4000-8000-0000000000b1' RETURNING 1) SELECT count(*) FROM u$q$, 0);

SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_count('School A sees its devices and scans only',
  'SELECT (SELECT count(*) FROM counter_devices) + (SELECT count(*) FROM scan_events)', 2);
SELECT pg_temp.expect_count('School A retires its device',
  $q$WITH u AS (UPDATE counter_devices SET is_active = false RETURNING 1) SELECT count(*) FROM u$q$, 1);
SELECT pg_temp.expect_fail('School A writes to the scan log',
  $q$INSERT INTO scan_events (id, school_id, device_id, kind, scanned_at, date, result) VALUES ('00000000-0000-4000-8000-0000000000e4', 9001, '00000000-0000-4000-8000-0000000000a1', 'scan', now(), '2026-11-20', 'ok')$q$);
SELECT pg_temp.act_as('public');
SELECT pg_temp.expect_count('Public sees no devices or scans', 'SELECT (SELECT count(*) FROM counter_devices) + (SELECT count(*) FROM scan_events)', 0);

\echo '--- Phase 21: closed (finalized) days ---'
SELECT pg_temp.act_as('counter', '9001');
SELECT pg_temp.expect_ok('Counter closes a day of its school',
  $q$INSERT INTO attendance_days (school_id, date, status, updated_at) VALUES (9001, '2026-11-18', 'FINALIZED', now())$q$);
SELECT pg_temp.expect_fail('Counter reopens a day',
  $q$UPDATE attendance_days SET status = 'REOPENED' WHERE school_id = 9001 AND date = '2026-11-18'$q$);
SELECT pg_temp.expect_fail('Counter closes a day of School B',
  $q$INSERT INTO attendance_days (school_id, date, status, updated_at) VALUES (9002, '2026-11-18', 'FINALIZED', now())$q$);
SELECT pg_temp.expect_ok('Counter writes an automatic absent',
  $q$INSERT INTO attendance_months (student_id, month, school_id, days_data, days_meta) VALUES (9001, '2026-08', 9001, '{"18": "A"}', '{"18": [1755500000, "auto"]}')$q$);
SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_fail('Unknown day status',
  $q$INSERT INTO attendance_days (school_id, date, status, updated_at) VALUES (9001, '2026-11-17', 'MAYBE', now())$q$);
SELECT pg_temp.expect_count('School A reopens its day',
  $q$WITH u AS (UPDATE attendance_days SET status = 'REOPENED' WHERE date = '2026-11-18' RETURNING 1) SELECT count(*) FROM u$q$, 1);
SELECT pg_temp.expect_fail('School A closes a day of School B',
  $q$INSERT INTO attendance_days (school_id, date, status, updated_at) VALUES (9002, '2026-11-18', 'FINALIZED', now())$q$);
SELECT pg_temp.act_as('school_admin', '9002');
SELECT pg_temp.expect_count('School B sees none of School A''s days', 'SELECT count(*) FROM attendance_days', 0);
SELECT pg_temp.act_as('public');
SELECT pg_temp.expect_count('Public sees no closed days', 'SELECT count(*) FROM attendance_days', 0);

\echo '--- Phase 22: database size history is platform-only ---'
SELECT pg_temp.act_as('super_admin');
SELECT pg_temp.expect_ok('Super Admin records a measurement', $q$INSERT INTO db_size_snapshots (database_bytes, tables) VALUES (1000, '[]')$q$);
SELECT pg_temp.expect_fail('Negative database size', $q$INSERT INTO db_size_snapshots (database_bytes, tables) VALUES (-1, '[]')$q$);
SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_count('School Admin sees no measurements', 'SELECT count(*) FROM db_size_snapshots', 0);
SELECT pg_temp.expect_fail('School Admin adds a measurement', $q$INSERT INTO db_size_snapshots (database_bytes, tables) VALUES (1, '[]')$q$);
SELECT pg_temp.act_as('counter', '9001');
SELECT pg_temp.expect_count('Counter sees no measurements', 'SELECT count(*) FROM db_size_snapshots', 0);
SELECT pg_temp.act_as('public');
SELECT pg_temp.expect_count('Public sees no measurements', 'SELECT count(*) FROM db_size_snapshots', 0);

\echo '--- The audit log is append-only for everyone ---'
SELECT pg_temp.act_as('system');
INSERT INTO audit_logs (school_id, action) VALUES (9001, 'test.real');
SELECT pg_temp.act_as('super_admin');
SELECT pg_temp.expect_count('Super Admin cannot delete audit entries',
  $q$WITH d AS (DELETE FROM audit_logs RETURNING 1) SELECT count(*) FROM d$q$, 0);
SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_count('School Admin cannot delete audit entries',
  $q$WITH d AS (DELETE FROM audit_logs RETURNING 1) SELECT count(*) FROM d$q$, 0);

\echo '--- Student CNIC ---'
SELECT pg_temp.act_as('system');
SELECT pg_temp.expect_fail('CNIC in the wrong format',
  $q$UPDATE students SET cnic = '3520212345672' WHERE id = 9001$q$);
UPDATE students SET cnic = '35202-1234567-1', date_of_birth = '2014-05-03' WHERE id = 9001;
UPDATE students SET cnic = '35202-1234567-1', date_of_birth = '2014-05-03' WHERE id = 9002;
SELECT pg_temp.expect_fail('Same CNIC twice in one school',
  $q$INSERT INTO students (school_id, student_code, full_name, cnic, qr_token, updated_at) VALUES (9001, 'A-CN', 'Copy', '35202-1234567-1', 'tokenCNCNCNCNCNCNCNCNCN', now())$q$);
SELECT pg_temp.expect_count('The same CNIC may exist in two schools (a student who moved)',
  $q$SELECT count(*) FROM students WHERE cnic = '35202-1234567-1'$q$, 2);

\echo '--- Public student card scope ---'
SELECT pg_temp.act_as('student_card');
SELECT set_config('app.card_cnic', '35202-1234567-1', true), set_config('app.card_dob', '2014-05-03', true);
SELECT pg_temp.expect_count('Card: both schools'' matching students', 'SELECT count(*) FROM students', 2);
SELECT pg_temp.expect_count('Card: only their classes', 'SELECT count(*) FROM class_groups WHERE id NOT IN (SELECT class_group_id FROM students WHERE class_group_id IS NOT NULL)', 0);
SELECT pg_temp.expect_count('Card: no attendance, users, photos or settings',
  'SELECT (SELECT count(*) FROM attendance_months) + (SELECT count(*) FROM users) + (SELECT count(*) FROM student_photos) + (SELECT count(*) FROM school_settings)', 0);
SELECT pg_temp.expect_count('Card: cannot change the student',
  $q$WITH u AS (UPDATE students SET full_name = 'Hacked' RETURNING 1) SELECT count(*) FROM u$q$, 0);
SELECT set_config('app.card_dob', '2014-05-04', true);
SELECT pg_temp.expect_count('Card: wrong date of birth shows nothing',
  'SELECT (SELECT count(*) FROM students) + (SELECT count(*) FROM schools) + (SELECT count(*) FROM class_groups)', 0);
SELECT set_config('app.card_dob', '2014-05-03', true);
SELECT pg_temp.act_as('system');
UPDATE schools SET status = 'INACTIVE' WHERE id = 9002;
SELECT pg_temp.act_as('student_card');
SELECT pg_temp.expect_count('Card: an inactive school is not shown', 'SELECT count(*) FROM schools', 1);
SELECT pg_temp.act_as('system');
UPDATE schools SET status = 'ACTIVE' WHERE id = 9002;
SELECT pg_temp.act_as('public');
SELECT pg_temp.expect_count('The normal public scope sees no students even with card settings', 'SELECT count(*) FROM students', 0);
SELECT set_config('app.card_cnic', '', true), set_config('app.card_dob', '', true);
SELECT pg_temp.act_as('school_admin', '9001');
SELECT pg_temp.expect_count('Card attempt log is platform-only', 'SELECT count(*) FROM card_lookups', 0);

\echo '--- Tenant scope guard (app_enter_scope, used by every app transaction) ---'
SELECT app_enter_scope('school_admin', '9002', '', '', '');
SELECT pg_temp.expect_count('Guard: School B admin sees only School B students', 'SELECT count(*) FROM students WHERE school_id <> 9002', 0);
SELECT pg_temp.expect_count('Guard: School B admin sees only School B attendance', 'SELECT count(*) FROM attendance_months WHERE school_id <> 9002', 0);
SELECT pg_temp.expect_count('Guard: running role cannot bypass Row-Level Security',
  'SELECT count(*) FROM pg_roles WHERE rolname = current_user AND (rolbypassrls OR rolsuper)', 0);
SELECT app_enter_scope('counter', '9001', '', '', '');
SELECT pg_temp.expect_count('Guard: counter of School A sees no School B students', 'SELECT count(*) FROM students WHERE school_id = 9002', 0);
SELECT app_enter_scope('super_admin', '', '', '', '');
SELECT pg_temp.expect_count('Guard: Super Admin sees both schools', 'SELECT count(DISTINCT school_id) FROM students WHERE school_id IN (9001, 9002)', 2);
SELECT app_enter_scope('public', '', '', '', '');
SELECT pg_temp.expect_count('Guard: public sees no students or attendance', 'SELECT (SELECT count(*) FROM students) + (SELECT count(*) FROM attendance_months)', 0);

-- Stop with an error if any check failed.
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM test_failures;
  IF n > 0 THEN
    RAISE EXCEPTION '% CHECK(S) FAILED', n;
  END IF;
  RAISE NOTICE 'ALL CHECKS PASSED';
END $$;

ROLLBACK;
\echo '--- Done. All test data rolled back. ---'
