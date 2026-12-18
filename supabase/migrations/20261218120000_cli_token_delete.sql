-- Keep the token row as the parent of its audit events.
alter table public.cli_tokens
  add column deleted_at timestamptz,
  add constraint cli_tokens_delete_requires_revocation
    check (deleted_at is null or revoked_at is not null);
