-- Who wrote a venue's reply to a review. It shows only while that account is the place's verified
-- owner.
-- @requires column venue_reviews.venue_reply_user_id

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'venue_reviews'::regclass
       AND attname = 'venue_reply_user_id'
       AND NOT attisdropped
  ) THEN
    ALTER TABLE venue_reviews
      ADD COLUMN venue_reply_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

    UPDATE venue_reviews vr
       SET venue_reply_user_id = vp.user_id
      FROM venue_profiles vp
     WHERE vr.venue_reply IS NOT NULL
       AND vp.google_place_id = vr.google_place_id
       AND vp.verified = true
       AND vp.user_id IS NOT NULL
       AND (
         vr.venue_replied_at IS NULL
         OR vr.venue_replied_at >= GREATEST(
              vp.created_at,
              (SELECT MAX(ma.created_at)
                 FROM moderation_actions ma
                WHERE ma.action = 'venue_verified'
                  AND ma.content_type = 'venue_profile'
                  AND ma.content_id = vp.id)
            )
       );
  END IF;
END $$;
