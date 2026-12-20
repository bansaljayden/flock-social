-- The moderation log covers venue verification, tier changes and opening evidence. An owner's
-- delete only marks the row, so content under review is still there for the moderator.

ALTER TABLE moderation_actions DROP CONSTRAINT IF EXISTS moderation_actions_action_check;

ALTER TABLE moderation_actions ADD CONSTRAINT moderation_actions_action_check
  CHECK (action IN (
    'content_hidden',
    'content_restored',
    'content_removed',
    'user_warned',
    'user_banned',
    'user_unbanned',
    'dismissed',
    'venue_verified',
    'venue_unverified',
    'tier_changed',
    'evidence_viewed'
  ));

ALTER TABLE venue_promotions ADD COLUMN IF NOT EXISTS owner_deleted_at TIMESTAMPTZ;

ALTER TABLE venue_events ADD COLUMN IF NOT EXISTS owner_deleted_at TIMESTAMPTZ;
