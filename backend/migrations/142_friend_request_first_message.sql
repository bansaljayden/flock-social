-- @requires column friendships.first_message
-- @requires column friendships.first_message_client_id
-- @requires column friendships.first_message_at
-- @requires column friendships.first_message_hidden
-- @requires column friendships.asked_at
--
-- 142: the one message a friend request can carry.
--
-- ASCII only, like 094, 100-102, 136, 137, 140 and 141: the embedded server
-- the boot-safety suite runs is WIN1252.
--
-- WHY. A direct message needs an accepted friendship or an earlier message, so
-- the first thing somebody typed to a person they had not added was refused,
-- and the only way on was a request that said nothing but a name. The request
-- now takes that first message with it: the other person reads it beside
-- Accept and Decline, and accepting puts it in the conversation.
--
-- WHY HERE AND NOT IN direct_messages. One stored direct message IS a
-- relationship (utils/relationships.js hasDmRelationship): it opens the thread
-- in both directions, votes, pins and live location included. A message
-- waiting on an answer must not do that, so it stays on the request until the
-- answer is yes and is moved into direct_messages then.
--
-- WHO WRITES IT. utils/firstMessage.js, through POST /api/friends/request.
-- One per request: the write only lands while the column is NULL.
--
-- WHO READS IT. GET /api/friends/pending for the person asked, GET /api/dm for
-- the person who wrote it, and the accept, which moves it and clears it.
--
-- first_message_hidden: written after a decline, so the person asked has never
-- seen it. The requester is not told of the decline and their message is held
-- as usual; a report by the other person must not be what shows it to them.
--
-- asked_at: when the requester last asked, for their own Sent list, where it
-- differs from created_at. created_at is the clock of the one-a-day cooldown
-- on a declined request and has to stay put when one is cancelled and sent
-- again; shown to the requester, the old date told them it had been declined.
--
-- ADDITIVE. Nullable columns with no default are a catalog change: no rewrite
-- and no scan. A replay is a no-op.

ALTER TABLE friendships ADD COLUMN IF NOT EXISTS first_message TEXT;
ALTER TABLE friendships ADD COLUMN IF NOT EXISTS first_message_client_id VARCHAR(64);
ALTER TABLE friendships ADD COLUMN IF NOT EXISTS first_message_at TIMESTAMP;
ALTER TABLE friendships ADD COLUMN IF NOT EXISTS first_message_hidden BOOLEAN;
ALTER TABLE friendships ADD COLUMN IF NOT EXISTS asked_at TIMESTAMP;
