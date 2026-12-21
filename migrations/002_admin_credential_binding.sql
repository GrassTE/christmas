-- Bind administrator sessions to a hash of the current config credentials.
-- Changing admin.username or admin.password in config/app.json then revokes
-- existing admin sessions immediately, without relying on a restart alone.

ALTER TABLE sessions
  ADD COLUMN admin_credential_tag CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL
  AFTER admin_username;
