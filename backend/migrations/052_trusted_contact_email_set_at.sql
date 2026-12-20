-- When a trusted contact's address joined the list, which can be later than the contact did.

-- @requires column trusted_contacts.email_set_at

ALTER TABLE trusted_contacts ADD COLUMN IF NOT EXISTS email_set_at TIMESTAMP;

-- Every address so far has been there since its row was made.
UPDATE trusted_contacts SET email_set_at = created_at WHERE email_set_at IS NULL;
