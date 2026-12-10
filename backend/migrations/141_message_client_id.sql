-- @requires column messages.client_id
-- @requires column direct_messages.client_id
--
-- 141: the sender's own name for a send, kept on the row.
--
-- ASCII only, like 094, 100-102, 136, 137 and 140: the embedded server the
-- boot-safety suite runs is WIN1252.
--
-- WHY. Every send carries a short token its own app minted (client_id). The
-- server handed it back on the sender's copy and kept nothing, so the token
-- could tell two in-flight bubbles apart and could do nothing once the
-- connection that carried the answer was gone. Two things followed.
--
--   1. A message whose answer was lost showed "Didn't send. Tap to retry" on
--      a phone whose message had in fact been stored, and the retry stored it
--      again: the other people in the chat read the same line twice. That is
--      a send on a bad connection, which is where this app is used.
--   2. A photo whose answer was lost stayed on screen as an unsent bubble
--      beside its own stored row for good, because a stored row carried
--      nothing that tied it to the bubble and two photos cannot be told apart
--      by looks.
--
-- WHO WRITES IT. The four send paths (send_message and send_dm in
-- sockets/handlers.js, POST /flocks/:id/messages and POST /dm/:userId in
-- routes/messages.js), with the validated token or NULL.
--
-- WHO READS IT. The same four paths, before they store anything: a token this
-- sender has already used in this conversation is answered with the row it
-- stored, and nothing is written, screened or delivered a second time. And
-- the two history reads, which return it on the reader's OWN rows only. It is
-- never sent to anybody but the account that sent the message.
--
-- THE UNIQUE INDEXES are what make "already stored" true under a race: two
-- copies of one send arriving together cannot both insert. Partial, so the
-- rows that carry no token (every row before this, system rows, a send from
-- a client that sent a malformed one) are outside it. sender_id leads because
-- the token is only unique to its sender; a NULL sender_id (a deleted
-- member's messages) never collides, NULLs being distinct.
--
-- ADDITIVE. A nullable column with no default is a catalog change: no rewrite
-- and no scan. Each index is built over the rows that have a token, which on
-- the day this lands is none. A replay is a no-op.

ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_id VARCHAR(64);
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS client_id VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_sender_client_id
  ON messages (sender_id, client_id) WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_direct_messages_sender_client_id
  ON direct_messages (sender_id, client_id) WHERE client_id IS NOT NULL;
