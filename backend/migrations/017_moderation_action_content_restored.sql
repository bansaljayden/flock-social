-- The moderation log gets an action for putting hidden content back.

ALTER TABLE moderation_actions DROP CONSTRAINT IF EXISTS moderation_actions_action_check;

ALTER TABLE moderation_actions ADD CONSTRAINT moderation_actions_action_check
  CHECK (action IN (
    'content_hidden',
    'content_restored',
    'content_removed',
    'user_warned',
    'user_banned',
    'user_unbanned',
    'dismissed'
  )) NOT VALID;
