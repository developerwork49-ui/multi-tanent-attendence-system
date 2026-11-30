-- Plan changes and renewals no longer keep any old dates: the replaced
-- subscription ends at the moment the new one starts (see
-- startSubscription / closeCurrent). This brings the history of
-- subscriptions replaced BEFORE that rule in line: a CANCELLED
-- subscription that was replaced by a newer one of the same school now
-- ends when the newer one was created, instead of showing its old,
-- never-used end date (for example a renewal that showed January 2027).
--
-- Only CANCELLED rows change, only their end date, and only when it lay
-- after the moment they were replaced. Active subscriptions, payments,
-- students and attendance are not touched.

SELECT set_config('app.role', 'system', true);

UPDATE "subscriptions" AS s
SET "ends_at" = r.replaced_at, "updated_at" = now()
FROM (
  SELECT old.id, min(newer.created_at) AS replaced_at
  FROM "subscriptions" AS old
  JOIN "subscriptions" AS newer ON newer.school_id = old.school_id AND newer.id > old.id
  WHERE old.status = 'CANCELLED'
  GROUP BY old.id
) AS r
WHERE s.id = r.id
  AND s.ends_at > r.replaced_at
  AND s.starts_at < r.replaced_at;
