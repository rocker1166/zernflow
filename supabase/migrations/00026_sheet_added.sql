-- When a chat's person was put on the team's calling sheet (or found there). Set once, so a row the team deletes
-- from the sheet is not added again.
alter table conversations add column sheet_added_at timestamptz;
