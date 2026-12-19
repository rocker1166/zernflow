-- AI DM agent: rules and facts the team teaches it from Slack ("remember: single room is ₹32,999").
-- scope: 'global' (every chat), a trip folder key (e.g. 'kashmir-jan-2027'), or 'sign_off' (the closing line
-- added to every Instagram/Facebook reply; the newest one wins over routing.json).
create table ai_team_notes (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  scope text not null default 'global',
  text text not null check (length(text) between 1 and 2000),
  added_by text,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by text
);
create index ai_team_notes_live on ai_team_notes (workspace_id, created_at) where removed_at is null;
alter table ai_team_notes enable row level security;
