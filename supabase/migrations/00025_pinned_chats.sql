-- A chat pinned by the team stays on top of everyone's Inbox.
alter table conversations add column pinned_at timestamptz;
