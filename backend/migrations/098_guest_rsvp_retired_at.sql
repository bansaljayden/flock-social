-- @requires column guest_rsvps.retired_at
-- When a guest's answer left the plan because they joined as a member, which is not a takedown.

ALTER TABLE guest_rsvps ADD COLUMN IF NOT EXISTS retired_at TIMESTAMPTZ;

UPDATE guest_rsvps g
   SET retired_at = NOW()
 WHERE g.is_hidden IS TRUE
   AND g.retired_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM content_reports r
                    WHERE r.content_type = 'guest_rsvp' AND r.content_id = g.id)
   AND NOT EXISTS (SELECT 1 FROM moderation_actions a
                    WHERE a.content_type = 'guest_rsvp' AND a.content_id = g.id);
