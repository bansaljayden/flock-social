-- @noTransaction
-- Lets message_type be 'system' on databases where 067 ran without it, with no long lock on the
-- table.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'messages'::regclass
       AND conname = 'messages_message_type_check'
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%''system''%'
  ) THEN
    ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_message_type_check;
    ALTER TABLE messages ADD CONSTRAINT messages_message_type_check
      CHECK (message_type IN ('text', 'venue_card', 'image', 'system')) NOT VALID;
  END IF;
END $$;

ALTER TABLE messages VALIDATE CONSTRAINT messages_message_type_check;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'messages'::regclass
       AND conname = 'messages_message_type_check'
       AND contype = 'c'
       AND convalidated
       AND pg_get_constraintdef(oid) LIKE '%''system''%'
  ) THEN
    RAISE EXCEPTION '081: messages_message_type_check still refuses message_type system';
  END IF;
END $$;
