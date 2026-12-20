-- A small copy of each chat photo, so opening a chat does not download every full image.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS thumb_url TEXT;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS thumb_url TEXT;
