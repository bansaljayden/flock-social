-- One account per mailbox: spellings that reach the same inbox count as one address.
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_canonical_email ON users ((
  CASE
    WHEN split_part(LOWER(email), '@', 2) IN ('gmail.com', 'googlemail.com')
      THEN regexp_replace(split_part(split_part(LOWER(email), '@', 1), '+', 1), '\.', '', 'g') || '@gmail.com'
    ELSE LOWER(email)
  END
));
