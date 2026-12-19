/**
 * Optional WhatsApp ping to the team's own numbers when the agent hands a chat over (Slack is the main alert, see
 * slack-leads.ts). Sent from Kaafila's WhatsApp number through Meta's Cloud API as an approved template, because
 * the team usually hasn't messaged that number in the last 24 hours, so free text would not arrive.
 * Off unless all four are set: AI_AGENT_ALERT_NUMBERS (comma-separated), AI_AGENT_ALERT_TEMPLATE (an APPROVED
 * utility template whose body has one {{1}}), WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID.
 * An alert never blocks or fails the reply itself.
 */

import { chatLink } from "./slack";

const GRAPH = "https://graph.facebook.com/v23.0";

export interface AlertInput {
  name: string | null;
  platform: string;
  /** Their number: from the chat, or their WhatsApp number. */
  phone: string | null;
  handoff: "callback" | "human";
  reason: string;
  lastMessage: string;
  conversationId: string;
}

export function alertNumbers(): string[] {
  return (process.env.AI_AGENT_ALERT_NUMBERS || "")
    .split(",")
    .map((n) => n.replace(/\D/g, ""))
    .filter((n) => n.length >= 10 && n.length <= 15)
    .map((n) => (n.length === 10 ? `91${n}` : n));
}

export function alertsOn(): boolean {
  return whatsappAlertsOn();
}

function whatsappAlertsOn(): boolean {
  return (
    alertNumbers().length > 0 &&
    !!process.env.AI_AGENT_ALERT_TEMPLATE &&
    !!process.env.WHATSAPP_TOKEN &&
    !!process.env.WHATSAPP_PHONE_NUMBER_ID
  );
}

/** WhatsApp refuses template values with new lines, tabs or 4+ spaces in a row, and caps them near 1,024. */
function flat(s: string, max: number): string {
  const one = s.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** The one-line alert for the WhatsApp template. Pure. */
export function alertText(a: AlertInput): string {
  const who = a.name?.trim() || "Someone";
  const what = a.handoff === "callback" ? "wants a call back" : "needs a person on the team";
  const phone = a.phone ? ` Number: ${a.phone}.` : " No number yet.";
  const link = chatLink(a.conversationId);
  return flat(
    `${who} on ${a.platform} ${what}: ${a.reason || "see the chat"}.${phone} Last message: "${flat(a.lastMessage, 200)}". Open the chat: ${link}`,
    1000
  );
}

/** Sends the alert to every team number. Returns how many went out; logs failures, never throws. */
export async function sendTeamAlert(a: AlertInput): Promise<number> {
  if (!whatsappAlertsOn()) return 0;
  let sent = 0;
  const text = alertText(a);
  for (const to of alertNumbers()) {
    try {
      const res = await fetch(`${GRAPH}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "template",
          template: {
            name: process.env.AI_AGENT_ALERT_TEMPLATE,
            language: { code: process.env.AI_AGENT_ALERT_LANG || "en" },
            components: [{ type: "body", parameters: [{ type: "text", text }] }],
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) sent++;
      else console.error(`AI agent team alert to …${to.slice(-4)}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    } catch (err) {
      console.error(`AI agent team alert to …${to.slice(-4)} failed:`, err instanceof Error ? err.message : err);
    }
  }
  return sent;
}
