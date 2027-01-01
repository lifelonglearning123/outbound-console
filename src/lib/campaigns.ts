import "server-only";
import { all, get, run, tx, logActivity } from "./db";
import { FILTER_BLOCKED } from "./leads";
import { requireClient } from "./clients";
import { instantly, InstantlyError, type CampaignSchedule } from "./instantly";
import { campaignState } from "./connection";
import { DEFAULT_TIMEZONE } from "./timezones";
import type { Gateway } from "./mailhost";
import { htmlToText, sanitizeEmailHtml } from "./merge";
import { mailboxHealth, restingOnly, sendList } from "./mailboxHealth";

// mode "fixed" = the client wrote this email (subject/body with merge fields); otherwise the AI writes it from `instructions`.
// new_subject = an AI-written follow-up gets its own subject; a "fixed" follow-up has one if `subject` is filled in.
export type Step = { delay_days: number; instructions: string; mode?: "ai" | "fixed"; subject?: string; body?: string; new_subject?: boolean };
export type Schedule = { days: number[]; from: string; to: string; timezone: string };

export type Campaign = {
  id: number;
  client_id: number;
  instantly_campaign_id: string | null;
  name: string;
  status: string;
  instantly_status: number | null;
  steps: Step[];
  schedule: Schedule;
  daily_limit: number;
  accounts: string[];
  stop_on_reply: number;
  managed: number;
  not_sending: string | null;
  hold_after: number | null;   // steps live in Instantly; later steps are on hold (null = no hold)
  release_to: number | null;   // while releasing a hold: how many steps will be live once applied
  ghl_tag: string | null;      // contacts with this Nexus Portal tag join the campaign automatically
  hold_gateways: Gateway[];    // mail filters this campaign doesn't send to (mailhost.ts); managed on the Contacts page
  match_esp: number;           // Instantly's ESP matching: Google mailboxes write to Google recipients, Microsoft to Microsoft
  sending_diag: string | null; // Instantly's sending-status for the campaign (JSON), refreshed by the sync while active
  sending_diag_at: string | null;
  last_synced_at: string | null;
  created_at: string;
  source: "console" | "nexus"; // 'nexus': run from Nexus, which writes, approves and answers (nexus.ts)
  nexus_campaign_id: string | null;
  nexus_webhook_id: string | null;
  nexus_webhook_url: string | null;
  nexus_webhook_token_hash: string | null;
  start_at: string | null;      // when a draft campaign is scheduled to start, in UTC (scheduling.ts)
  start_problem: string | null; // why a scheduled start didn't happen
  archived_at: string | null;   // put away out of the campaigns list
  waiting_mailbox_at: string | null; // started, but every mailbox it sends from is resting: it starts when one is back
  send_resting: number;         // someone chose to send from its resting mailboxes anyway
};

/** Run from Nexus: the console checks addresses and sends, but never writes, approves or answers for it. */
export const isNexus = (c: Pick<Campaign, "source"> | null | undefined) => c?.source === "nexus";

/** Said on every page of a Nexus campaign, and by every action it refuses. */
export const NEXUS_NOTICE =
  "Run from Nexus. The steps, the emails and replies are handled there. Contacts, address checks, mail filters, mailboxes and statistics work as usual here.";

/** SQL: the lead (aliased `a`) is in a campaign run from Nexus. */
export const IN_NEXUS_CAMPAIGN = (a: string) =>
  `EXISTS (SELECT 1 FROM campaigns nc WHERE nc.id = ${a}.campaign_id AND nc.source = 'nexus')`;

export const DEFAULT_STEPS: Step[] = [
  { delay_days: 3, instructions: "First touch. One specific observation about them, the problem we solve, one proof point, a soft question as the CTA. Under 90 words." },
  { delay_days: 4, instructions: "Short follow-up in the same thread. Add a different angle or proof point. Under 50 words." },
  { delay_days: 0, instructions: "Final polite break-up email. Offer to close the loop. Under 40 words." },
];

export const DEFAULT_SCHEDULE: Schedule = { days: [1, 2, 3, 4, 5], from: "08:30", to: "17:00", timezone: DEFAULT_TIMEZONE };

type CampaignDbRow = Omit<Campaign, "steps" | "schedule" | "accounts" | "hold_gateways"> & {
  steps: string; schedule: string; accounts: string; hold_gateways: string | null;
};

function parse(row: CampaignDbRow): Campaign {
  const j = <T,>(s: string, fallback: T): T => {
    try {
      return JSON.parse(s) ?? fallback;
    } catch {
      return fallback;
    }
  };
  return {
    ...row,
    steps: j(row.steps, []),
    schedule: { ...DEFAULT_SCHEDULE, ...j(row.schedule, {}) },
    accounts: j(row.accounts, []),
    hold_gateways: j(row.hold_gateways ?? '["mimecast"]', ["mimecast"] as Gateway[]),
  };
}

/**
 * A client's mailboxes for the "Send from" list: whether each can send now, and in a few words why not or how ready it
 * is (resting, easing in, still warming up), so a mailbox that isn't ready isn't added without knowing.
 */
export async function formMailboxes(clientId: number) {
  return (await mailboxHealth(clientId)).sort((a, b) => a.email.localeCompare(b.email)).map((m) => ({
    email: m.email,
    healthy: m.state.key === "sending" || m.state.key === "easing",
    ready: m.readiness.ready,
    // Ticked for a new campaign: one still in its first weeks of warmup, or whose warmup is off or failing, waits for
    // someone to choose it. A quiet week of warmup data alone doesn't untick an established mailbox.
    byDefault:
      (m.state.key === "sending" || m.state.key === "easing") &&
      (m.readiness.ready || (m.readiness.tone !== "bad" && !(m.readiness.daysLeft && m.readiness.daysLeft > 0))),
    resting: m.state.key === "resting",
    // Day of its first two weeks of warmup, while it can send but isn't ready (null once it's through them).
    warmingDay: m.state.key !== "resting" && !m.readiness.ready && m.readiness.daysLeft && m.readiness.daysLeft > 0 && m.warmupAgeDays !== null ? m.warmupAgeDays + 1 : null,
    note:
      m.state.key === "resting"
        ? `resting: won't send until ${
            m.rest?.kind === "manual"
              ? "you put it back"
              : m.rest?.returnsInDays != null
                ? `about ${new Date(Date.now() + m.rest.returnsInDays * 86400_000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`
                : "its warmup is healthy again"
          }`
        : m.state.key === "error"
          ? "not connected"
          : m.state.key === "paused" || m.state.key === "maintenance"
            ? "paused"
            : m.state.key === "easing"
              ? `easing in: ${m.ramp?.limit ?? "–"} a day`
              : m.readiness.ready
                ? ""
                : m.readiness.label.toLowerCase(),
    reason: m.detail,
    provider: m.provider,
  }));
}


export async function getCampaign(id: number): Promise<Campaign | undefined> {
  const row = await get<CampaignDbRow>("SELECT * FROM campaigns WHERE id = ?", id);
  return row ? parse(row) : undefined;
}

export async function requireCampaign(id: number): Promise<Campaign> {
  const c = await getCampaign(id);
  if (!c) throw new Error(`Campaign ${id} not found`);
  return c;
}

/** Custom-variable names the approved copy is delivered through. */
export const subjectVar = (step: number) => `subject_${step}`;
export const bodyVar = (step: number) => `body_${step}`;

/**
 * Whether a step (zero-based `i`) goes out as a new email with its own subject. The first always does. A follow-up
 * without one is sent with a blank subject, which Instantly sends as a reply in the same thread; with one, in a new thread.
 */
export const hasOwnSubject = (s: Step, i: number) => i === 0 || (s.mode === "fixed" ? !!s.subject?.trim() : !!s.new_subject);

/**
 * Whether an edit changes the email a step prepares. The wait between emails isn't part of the email. Compared as they'd
 * be saved, because re-saving isn't an edit: older emails were stored before they were cleaned, and a form submission
 * can change the line endings.
 */
export function stepEmailChanged(a: Step, b: Step): boolean {
  if ((a.mode === "fixed") !== (b.mode === "fixed")) return true;
  const text = (s: string | undefined) => (s ?? "").replace(/\r\n?/g, "\n").trim();
  const html = (s: string | undefined) => text(sanitizeEmailHtml(s ?? ""));
  return a.mode === "fixed"
    ? text(a.subject) !== text(b.subject) || html(a.body) !== html(b.body)
    : text(a.instructions) !== text(b.instructions) || !!a.new_subject !== !!b.new_subject;
}

export function toInstantlySchedule(s: Schedule): CampaignSchedule {
  const days = Object.fromEntries(["0", "1", "2", "3", "4", "5", "6"].map((d) => [d, s.days.includes(Number(d))]));
  return {
    schedules: [
      { name: "Outbound Console", timing: { from: s.from, to: s.to }, days: days as CampaignSchedule["schedules"][0]["days"], timezone: s.timezone },
    ],
  };
}

/** Steps currently live in Instantly. Steps after a hold are kept here until the hold is released. */
export const liveSteps = (c: Pick<Campaign, "steps" | "hold_after">) => Math.min(c.hold_after ?? c.steps.length, c.steps.length);

/** Steps each lead needs approved copy for right now (includes a release in progress). */
export const writeTarget = (c: Pick<Campaign, "steps" | "hold_after" | "release_to">) =>
  Math.min(c.release_to ?? liveSteps(c), c.steps.length);

function toInstantlyBody(c: Campaign, emailList: string[], live = liveSteps(c)) {
  return {
    name: c.name,
    campaign_schedule: toInstantlySchedule(c.schedule),
    sequences: [
      {
        steps: c.steps.slice(0, live).map((s, i) => ({
          type: "email",
          delay: s.delay_days,
          delay_unit: "days",
          variants: [{ subject: hasOwnSubject(s, i) ? `{{${subjectVar(i + 1)}}}` : "", body: `{{${bodyVar(i + 1)}}}` }],
        })),
      },
    ],
    email_list: emailList,
    daily_limit: c.daily_limit,
    match_lead_esp: c.match_esp === 1,
    stop_on_reply: c.stop_on_reply === 1,
    stop_on_auto_reply: false,
    link_tracking: false,
    open_tracking: true,
    text_only: false,
    insert_unsubscribe_header: true,
  };
}

/** Create the campaign in Instantly (first time) or push local changes to it. Managed campaigns only. */
export async function syncCampaignToInstantly(id: number) {
  const c = await requireCampaign(id);
  if (!c.managed) throw new Error("This campaign was created in the sending platform directly; edit its copy there.");
  const client = await requireClient(c.client_id);
  if (!client.instantly_api_key) throw new Error("Client has no sending platform key");
  const api = instantly(client.instantly_api_key);
  // Resting mailboxes stay chosen here but out of Instantly's list until they're healthy again (mailboxHealth.ts).
  const body = toInstantlyBody(c, await sendList(c.client_id, c.id, c.accounts));

  const remote = c.instantly_campaign_id
    ? await api.patchCampaign(c.instantly_campaign_id, body)
    : await api.createCampaign(body);
  // Remember the id straight away so a later failure can't lead to a duplicate campaign on retry.
  if (!c.instantly_campaign_id) await run("UPDATE campaigns SET instantly_campaign_id = ? WHERE id = ?", remote.id, id);

  // Shared workspace: tag the campaign so it belongs to this client. Re-applied on every save, so a failed
  // attempt is repaired by saving again.
  if (client.instantly_tag_id) await api.tagResources(client.instantly_tag_id, 2, [remote.id]);

  const vars = c.steps.slice(0, liveSteps(c)).flatMap((s, i) => (hasOwnSubject(s, i) ? [subjectVar(i + 1), bodyVar(i + 1)] : [bodyVar(i + 1)]));
  await api.addVariables(remote.id, vars);

  await run(
    "UPDATE campaigns SET instantly_campaign_id = ?, instantly_status = ?, status = ?, last_synced_at = ? WHERE id = ?",
    remote.id, remote.status, campaignState(remote.status), new Date().toISOString(), id,
  );
  await logActivity(c.client_id, "campaign", `${c.instantly_campaign_id ? "Updated" : "Created"} "${c.name}" in the sending platform`);
  return remote;
}

/**
 * Start or pause a campaign in Instantly. A campaign whose every mailbox is resting doesn't start: it waits, and starts
 * by itself when one is back (mailboxHealth.ts), unless someone chose to send from the resting ones anyway. Returns
 * whether it's now sending.
 */
export async function setCampaignRunning(id: number, running: boolean): Promise<boolean> {
  const c = await requireCampaign(id);
  if (!c.instantly_campaign_id) throw new Error("Campaign isn't in the sending platform yet");
  const client = await requireClient(c.client_id);
  const api = instantly(client.instantly_api_key!);
  const now = new Date().toISOString();
  const resting = running && !c.send_resting ? await restingOnly(c.client_id, c.accounts) : [];
  if (resting.length) {
    if (c.status === "active") {
      const remote = await api.pause(c.instantly_campaign_id);
      await run("UPDATE campaigns SET instantly_status = ?, status = ?, last_synced_at = ? WHERE id = ?", remote.status, campaignState(remote.status), now, id);
    }
    await run("UPDATE campaigns SET waiting_mailbox_at = COALESCE(waiting_mailbox_at, ?), start_at = NULL, start_problem = NULL WHERE id = ?", now, id);
    if (!c.waiting_mailbox_at) {
      await logActivity(
        c.client_id, "pause",
        `"${c.name}" is waiting for a mailbox: ${resting.join(", ")} ${resting.length === 1 ? "is" : "are"} resting and it sends from nothing else. ` +
          `It starts by itself when ${resting.length === 1 ? "it's" : "one is"} back.`,
      );
    }
    return false;
  }
  const remote = running ? await api.activate(c.instantly_campaign_id) : await api.pause(c.instantly_campaign_id);
  // Started or paused by hand, so it isn't waiting for a mailbox any more.
  await run(
    "UPDATE campaigns SET instantly_status = ?, status = ?, last_synced_at = ?, waiting_mailbox_at = NULL WHERE id = ?",
    remote.status, campaignState(remote.status), now, id,
  );
  // Started, so any schedule is over with.
  if (running) await run("UPDATE campaigns SET start_at = NULL, start_problem = NULL WHERE id = ?", id);
  await logActivity(c.client_id, running ? "resume" : "pause", `${running ? "Started" : "Paused"} "${c.name}"`);
  return running;
}

/**
 * After a campaign's mailboxes change: one that's sending with only resting mailboxes left starts waiting, and one
 * that was waiting starts once it has a mailbox that can send.
 */
export async function settleWaiting(id: number) {
  const c = await requireCampaign(id);
  if (!c.instantly_campaign_id || c.accounts.length === 0) return;
  const resting = c.send_resting ? [] : await restingOnly(c.client_id, c.accounts);
  if (resting.length ? c.status === "active" : c.waiting_mailbox_at && c.status !== "active") await setCampaignRunning(id, true);
}

/** Someone chose not to wait: the campaign sends from its resting mailboxes until one of them is back in the normal way. */
export async function sendFromResting(id: number) {
  const c = await requireCampaign(id);
  await run("UPDATE campaigns SET send_resting = 1 WHERE id = ?", id);
  await logActivity(c.client_id, "resume", `You chose to send "${c.name}" from its resting mailboxes rather than wait`);
}

/** Stop waiting for a mailbox: the campaign stays as it is and won't start by itself. */
export async function stopWaiting(id: number) {
  const c = await requireCampaign(id);
  if (!c.waiting_mailbox_at) return;
  await run("UPDATE campaigns SET waiting_mailbox_at = NULL WHERE id = ?", id);
  await logActivity(c.client_id, "pause", `"${c.name}" is no longer waiting for a mailbox, so it won't start by itself`);
}

/** A finished or unstarted campaign can be put away. One still sending or paused could still email someone, so it can't. */
export async function archiveCampaign(id: number) {
  const c = await requireCampaign(id);
  if (isNexus(c)) throw new Error(NEXUS_NOTICE);
  if (!["draft", "completed", "paused"].includes(c.status) || c.start_at) throw new Error("Only a campaign that's finished, paused or not started can be archived. Pause it or cancel its schedule first.");
  // Put away, so it mustn't start by itself when a resting mailbox comes back.
  await run("UPDATE campaigns SET archived_at = ?, waiting_mailbox_at = NULL WHERE id = ?", new Date().toISOString(), id);
  await logActivity(c.client_id, "campaign", `Archived "${c.name}"`);
}

export async function restoreCampaign(id: number) {
  const c = await requireCampaign(id);
  await run("UPDATE campaigns SET archived_at = NULL WHERE id = ?", id);
  await logActivity(c.client_id, "campaign", `Restored "${c.name}"`);
}

/**
 * Delete a campaign nobody was ever in. Anything with contacts is archived instead, because their history is what stops
 * them being emailed again. It goes from Instantly too, or the next sync would bring it back as an outside campaign.
 */
export async function deleteEmptyCampaign(id: number) {
  const c = await requireCampaign(id);
  if (isNexus(c) || !c.managed) throw new Error("This campaign is managed elsewhere, so it can't be deleted here.");
  const used = await get<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM leads WHERE campaign_id = ?) + (SELECT COUNT(*) FROM emails WHERE campaign_id = ?) n`,
    id, id,
  );
  if (c.status !== "draft" || Number(used?.n ?? 0) > 0) throw new Error("Only a campaign that never started and has no contacts can be deleted. You can archive this one instead.");
  if (c.instantly_campaign_id) {
    const client = await requireClient(c.client_id);
    try {
      await instantly(client.instantly_api_key!).deleteCampaign(c.instantly_campaign_id);
    } catch (e) {
      if (!(e instanceof InstantlyError && e.status === 404)) throw e; // already gone there
    }
  }
  await run("DELETE FROM campaigns WHERE id = ?", id);
  await logActivity(c.client_id, "campaign", `Deleted the empty campaign "${c.name}"`);
}

/**
 * Delete an archived campaign and everything in it: contacts, emails, replies and figures, here and in Instantly. What
 * must outlive it is kept first: anyone who replied, bounced or unsubscribed in it goes on the client's do-not-contact
 * list (suppressed_contacts), so no later campaign emails them. Archiving comes first, so this is always a second step.
 */
export async function deleteCampaignForGood(id: number) {
  const c = await requireCampaign(id);
  if (isNexus(c) || !c.managed) throw new Error("This campaign is managed elsewhere, so it can't be deleted here.");
  if (!c.archived_at) throw new Error("Archive the campaign first. An archived campaign can then be deleted for good.");
  if (c.instantly_campaign_id) {
    const client = await requireClient(c.client_id);
    try {
      await instantly(client.instantly_api_key!).deleteCampaign(c.instantly_campaign_id);
    } catch (e) {
      if (!(e instanceof InstantlyError && e.status === 404)) throw e; // already gone there
    }
  }
  const counts = await tx(async () => {
    const kept = await all<{ email: string }>(
      `INSERT INTO suppressed_contacts (client_id, email, reason)
       SELECT l.client_id, l.email, CASE WHEN COALESCE(l.instantly_status, 0) = -2 THEN 'unsubscribed'
                                         WHEN COALESCE(l.instantly_status, 0) = -1 THEN 'bounced' ELSE 'replied' END
       FROM leads l
       WHERE l.campaign_id = ? AND (COALESCE(l.instantly_status, 0) = -2 OR (COALESCE(l.instantly_status, 0) = -1 AND NOT ${FILTER_BLOCKED("l")})
         OR EXISTS (SELECT 1 FROM emails e WHERE e.campaign_id = l.campaign_id AND e.lead_email = l.email AND e.direction = 'in'
                      AND e.interest IS DISTINCT FROM 'ooo'))
       ON CONFLICT (client_id, email) DO NOTHING RETURNING email`,
      id,
    );
    const emails = await all<{ id: string }>(
      "DELETE FROM emails WHERE campaign_id = ? OR lead_id IN (SELECT id FROM leads WHERE campaign_id = ?) RETURNING id", id, id,
    );
    const leads = await all<{ id: number }>("DELETE FROM leads WHERE campaign_id = ? RETURNING id", id);
    await run("DELETE FROM campaigns WHERE id = ?", id);
    return { kept: kept.length, emails: emails.length, leads: leads.length };
  });
  await logActivity(
    c.client_id, "campaign",
    `Deleted "${c.name}" for good, with its ${counts.leads} contacts and ${counts.emails} emails.` +
      (counts.kept ? ` ${counts.kept} who replied, bounced or unsubscribed in it ${counts.kept === 1 ? "stays" : "stay"} blocked from later campaigns.` : ""),
  );
}

/** A new name, here and in Instantly (the sync reads names from there, so it has to change in both). */
export async function renameCampaign(id: number, name: string) {
  const c = await requireCampaign(id);
  if (isNexus(c)) throw new Error(NEXUS_NOTICE);
  if (!c.managed) throw new Error("This campaign was set up outside the console, so it is renamed there.");
  const next = name.trim().replace(/\s+/g, " ").slice(0, 120);
  if (!next) throw new Error("Give the campaign a name.");
  if (next === c.name) return;
  if (c.instantly_campaign_id) {
    const client = await requireClient(c.client_id);
    await instantly(client.instantly_api_key!).patchCampaign(c.instantly_campaign_id, { name: next });
  }
  await run("UPDATE campaigns SET name = ? WHERE id = ?", next, id);
  await logActivity(c.client_id, "campaign", `Renamed "${c.name}" to "${next}"`);
}

/** What's still missing from steps before they can be written or sent (held steps may be unfinished until released). */
export function campaignStepProblems(steps: Step[]): string[] {
  const problems: string[] = [];
  steps.forEach((s, i) => {
    const n = i + 1;
    if (s.mode === "fixed") {
      if (!htmlToText(s.body ?? "")) problems.push(`step ${n} has no email yet`);
      if (n === 1 && !s.subject?.trim()) problems.push("step 1 needs a subject line");
    } else if (!s.instructions.trim()) {
      problems.push(`step ${n} has no instructions for the AI`);
    }
  });
  return problems;
}

/** Leads already in Instantly for this campaign; once there are any, the live steps can only grow via a hold release. */
export async function pushedLeadCount(campaignId: number): Promise<number> {
  return (await get<{ n: number }>("SELECT COUNT(*) n FROM leads WHERE campaign_id = ? AND instantly_lead_id IS NOT NULL", campaignId))?.n ?? 0;
}
