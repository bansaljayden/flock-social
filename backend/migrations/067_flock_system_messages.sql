-- Messages a plan writes itself, such as somebody joining.

DO $$ BEGIN
  ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_message_type_check;
  ALTER TABLE messages ADD CONSTRAINT messages_message_type_check
    CHECK (message_type IN ('text', 'venue_card', 'image', 'system'));
EXCEPTION WHEN others THEN NULL; END $$;

-- Which event it is; the app writes the sentence.
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS system_kind VARCHAR(32);
