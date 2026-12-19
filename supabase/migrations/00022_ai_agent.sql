-- AI DM agent: answers Instagram/Facebook DMs that no flow handles, from a knowledge base and the live trip page.

-- off = nothing; draft = writes a suggested reply into the Inbox for a person to send; live = sends it.
alter table workspaces add column ai_agent_mode text not null default 'off'
  check (ai_agent_mode in ('off', 'draft', 'live'));

-- The Meta ad a chat started from (Meta sends it only on the first message after the click).
alter table conversations add column ad_id text;
alter table conversations add column ad_title text;
-- The Slack thread where the team follows this lead (set when the chat first becomes a lead).
alter table conversations add column slack_thread_ts text;

create table ai_replies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  contact_id uuid references contacts(id) on delete set null,
  -- draft: waiting for a person; sent; dismissed; held: the guard stopped it; skipped: nothing to say; failed
  status text not null check (status in ('draft', 'sent', 'dismissed', 'held', 'skipped', 'failed')),
  kind text not null default 'reply' check (kind in ('reply', 'follow_up')),
  trip_key text,
  messages jsonb not null default '[]',
  intent text,
  stage text,
  handoff text,
  handoff_reason text,
  lead jsonb,
  confidence numeric,
  notes text[],
  -- The newest message of theirs this reply answers; a newer one makes a draft stale.
  answers_at timestamptz,
  their_message text,
  model text,
  input_tokens int,
  output_tokens int,
  cache_read_tokens int,
  error text,
  sent_at timestamptz,
  sent_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index ai_replies_conversation_idx on ai_replies (conversation_id, created_at desc);
create index ai_replies_workspace_idx on ai_replies (workspace_id, created_at desc);

alter table ai_replies enable row level security;
create policy "Members read AI replies in their workspaces"
  on ai_replies for select using (is_workspace_member(workspace_id));
create policy "Members update AI replies in their workspaces"
  on ai_replies for update using (is_workspace_member(workspace_id)) with check (is_workspace_member(workspace_id));
grant select, update on ai_replies to authenticated;
grant select, insert, update, delete on ai_replies to service_role;

-- One pending AI job per chat: a new message moves its run time instead of adding a second job.
create unique index scheduled_jobs_one_ai_reply
  on scheduled_jobs ((payload->>'conversationId'))
  where type = 'ai_reply' and status = 'pending';

-- One pending daily Slack report.
create unique index scheduled_jobs_one_ai_report
  on scheduled_jobs ((type))
  where type = 'ai_daily_report' and status = 'pending';
