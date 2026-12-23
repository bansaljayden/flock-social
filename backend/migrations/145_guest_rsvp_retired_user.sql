-- @requires column guest_rsvps.retired_user_id
-- The account whose join retired a guest's answer. NULL on rows retired before this column.

ALTER TABLE guest_rsvps
  ADD COLUMN IF NOT EXISTS retired_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
