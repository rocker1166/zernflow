-- The phone number a person typed in their chat or comment (digits with the country code), for the
-- Inbox filter "Shared number". Written by the smart-tags run, which reads every chat anyway.
alter table conversations add column shared_phone text;
create index conversations_shared_phone on conversations (workspace_id, last_message_at desc)
  where shared_phone is not null;
