-- Guest invite tokens are 24 characters now, and 64 leaves room to grow.
ALTER TABLE flock_invite_links ALTER COLUMN token TYPE VARCHAR(64);
