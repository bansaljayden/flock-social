-- Assigns the reply authors of 083 again: a reply belongs to whoever held the venue when it was
-- written, and to nobody when that cannot be shown.

DO $$
DECLARE
  cutoff TIMESTAMPTZ;
BEGIN
  IF to_regclass('idx_venue_reviews_reply_user') IS NOT NULL THEN
    RETURN;
  END IF;

  SELECT applied_at INTO cutoff
    FROM schema_migrations
   WHERE name = '083_venue_reply_author.sql';

  -- No 083 row means it never assigned any.
  IF cutoff IS NOT NULL THEN
    WITH owner AS (
      -- The place's verified owner now, when that claim began, and its latest verification.
      SELECT vp.id AS profile_id,
             vp.user_id,
             vp.google_place_id,
             (SELECT MIN(v.created_at)
                FROM moderation_actions v
               WHERE v.action = 'venue_verified'
                 AND v.content_type = 'venue_profile'
                 AND v.content_id = vp.id
                 AND v.created_at > COALESCE(
                       (SELECT MAX(u.created_at)
                          FROM moderation_actions u
                         WHERE u.action = 'venue_unverified'
                           AND u.content_type = 'venue_profile'
                           AND u.content_id = vp.id),
                       '-infinity'::timestamptz)) AS claim_from,
             (SELECT MAX(v.created_at)
                FROM moderation_actions v
               WHERE v.action = 'venue_verified'
                 AND v.content_type = 'venue_profile'
                 AND v.content_id = vp.id) AS verified_last
        FROM venue_profiles vp
       WHERE vp.verified = true
         AND vp.user_id IS NOT NULL
         AND vp.google_place_id IS NOT NULL
    ),
    decided AS (
      SELECT vr.id,
             CASE
               WHEN vr.venue_replied_at IS NULL THEN NULL
               WHEN o.claim_from IS NULL OR vr.venue_replied_at < o.claim_from THEN NULL
               WHEN vr.venue_replied_at >= o.verified_last THEN o.user_id
               -- Refused when another claim was verified at that moment.
               WHEN EXISTS (
                 SELECT 1
                   FROM (SELECT DISTINCT r.content_id AS profile_id
                           FROM moderation_actions r
                          WHERE r.action IN ('venue_verified', 'venue_unverified')
                            AND r.content_type = 'venue_profile'
                            AND r.content_id <> o.profile_id) rival
                   LEFT JOIN venue_profiles rp ON rp.id = rival.profile_id
                  WHERE (rp.id IS NULL OR rp.google_place_id = vr.google_place_id)
                    AND (SELECT l.action
                           FROM moderation_actions l
                          WHERE l.action IN ('venue_verified', 'venue_unverified')
                            AND l.content_type = 'venue_profile'
                            AND l.content_id = rival.profile_id
                            AND l.created_at <= vr.venue_replied_at
                          ORDER BY l.created_at DESC, l.id DESC
                          LIMIT 1) = 'venue_verified'
               ) THEN NULL
               ELSE o.user_id
             END AS author
        FROM venue_reviews vr
        LEFT JOIN owner o ON o.google_place_id = vr.google_place_id
       WHERE vr.venue_reply IS NOT NULL
         AND (vr.venue_replied_at < cutoff
              OR (vr.venue_replied_at IS NULL
                  AND (vr.created_at IS NULL OR vr.created_at < cutoff)))
    )
    UPDATE venue_reviews vr
       SET venue_reply_user_id = d.author
      FROM decided d
     WHERE vr.id = d.id
       AND vr.venue_reply_user_id IS DISTINCT FROM d.author;
  END IF;

  CREATE INDEX idx_venue_reviews_reply_user
    ON venue_reviews (venue_reply_user_id)
    WHERE venue_reply_user_id IS NOT NULL;
END $$;
