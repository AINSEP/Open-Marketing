-- Manager account a linked account is reached through. NULL means the sign-in opens it directly.
ALTER TABLE workspace_account_binding ADD COLUMN login_account_id TEXT NULL;
