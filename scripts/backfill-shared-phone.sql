-- Fills conversations.shared_phone for the chats that are already there. Run once the app with
-- 00024_shared_phone is up (the smart-tags run does the reading). Safe to run again.
-- Every chat so far is read once more. Spread at 15 a minute, so new messages are still tagged on time
-- and Zernio's 60 calls a minute are left to the live automations. People already tagged go first.
update contact_tagging t set due_at = now() + (q.n / 15) * interval '1 minute', attempts = 0
from (
  select ct.contact_id,
         row_number() over (
           order by exists (
                      select 1 from contact_tags w join tags g on g.id = w.tag_id
                      where w.contact_id = ct.contact_id and g.name = 'Shared number'
                    ) desc,
                    max(c.last_message_at) desc nulls last
         ) as n
  from contact_tagging ct join conversations c on c.contact_id = ct.contact_id
  group by ct.contact_id
) q
where q.contact_id = t.contact_id and (t.due_at is null or t.due_at > now());
