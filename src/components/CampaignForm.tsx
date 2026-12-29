"use client";

import { useEffect, useRef, useState } from "react";
import { SubmitButton } from "./SubmitButton";
import type { Schedule, Step } from "@/lib/campaigns";
import { INSTANTLY_TIMEZONES } from "@/lib/timezones";
import { EmailEditor } from "./EmailEditor";

const DAYS = [
  { v: 1, l: "Mon" }, { v: 2, l: "Tue" }, { v: 3, l: "Wed" }, { v: 4, l: "Thu" },
  { v: 5, l: "Fri" }, { v: 6, l: "Sat" }, { v: 0, l: "Sun" },
];

type Props = {
  action: (form: FormData) => void;
  name: string;
  steps: Step[];
  schedule: Schedule;
  dailyLimit: number;
  accounts: string[];
  stopOnReply: boolean;
  /**
   * `note` says in a few words why a mailbox is out or how ready it is ("resting: back in about 2 days", "warming up,
   * day 9…"); `reason` is the detail. `provider` is who hosts it, for ESP matching.
   */
  mailboxes: {
    email: string; healthy: boolean; ready: boolean; note: string; reason: string | null; provider: "google" | "microsoft" | "other" | null;
    /** The console is resting it: it's kept out of sending until it's healthy again. */
    resting: boolean;
    /** Which day of its first two weeks of warmup it's on, while it's still in them. */
    warmingDay: number | null;
  }[];
  /** Instantly's ESP matching for this campaign. */
  matchEsp?: boolean;
  managed: boolean;
  submitLabel: string;
  holdAfter: number | null;
  /** Steps already live in Instantly with leads in them; the hold can then only move via "Release hold". */
  lockedLive: number;
  ghlTag: string | null;
  ghlTags: string[] | null; // null = client has no Nexus Portal connection
  /** New campaign: show the sections three steps at a time, with a check before creating. */
  wizard?: boolean;
};

const WIZARD_STEPS = ["Name and email", "Who it goes to and when", "Check and create"];
const DAY_LABEL: Record<string, string> = { 1: "Mon", 2: "Tue", 3: "Wed", 4: "Thu", 5: "Fri", 6: "Sat", 0: "Sun" };

export function CampaignForm(p: Props) {
  // uid keeps each step's editor attached to the right step when steps are removed.
  const [steps, setSteps] = useState<(Step & { uid: number })[]>(() => p.steps.map((s, i) => ({ ...s, uid: i })));
  const [hold, setHold] = useState<number>(p.holdAfter ?? 0);
  // Which mailboxes are ticked, to warn about ones that aren't ready and to judge ESP matching.
  const [chosen, setChosen] = useState<string[]>(p.accounts);
  const ticked = p.mailboxes.filter((m) => chosen.includes(m.email));
  const restingTicked = ticked.filter((m) => m.resting);
  const warmingTicked = ticked.filter((m) => m.warmingDay !== null);
  const otherNotReady = ticked.filter((m) => !m.resting && m.warmingDay === null && (!m.healthy || !m.ready));
  // Nothing ticked can send while the console rests it, so the campaign would wait.
  const allResting = restingTicked.length > 0 && !ticked.some((m) => m.healthy);
  const providers = new Set(p.mailboxes.filter((m) => chosen.includes(m.email)).map((m) => m.provider ?? "other"));
  const oneProvider = providers.size === 1 ? [...providers][0] : null;
  const effectiveHold = p.lockedLive ? (steps.length > p.lockedLive ? p.lockedLive : 0) : hold && hold < steps.length ? hold : 0;
  const update = (i: number, patch: Partial<Step>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  const [dirty, setDirty] = useState(false);
  // Changed from what was loaded: steps, hold and mailboxes are compared; typing marks it straight away (onInput).
  const loaded = useRef(JSON.stringify([p.steps, p.holdAfter ?? 0, p.accounts]));
  useEffect(() => {
    if (JSON.stringify([steps.map(({ uid: _uid, ...st }) => st), hold, chosen]) !== loaded.current) setDirty(true);
  }, [steps, hold, chosen]);
  // The sending settings in one line, for the folded Sending section (edit only; the new-campaign steps show it open).
  const dayText = (() => {
    const d = [...p.schedule.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    if (d.join() === "1,2,3,4,5") return "Mon–Fri";
    if (d.length === 7) return "Every day";
    return d.map((v) => DAY_LABEL[String(v)]).join(", ");
  })();
  const sendingSummary = `${dayText}, ${p.schedule.from}–${p.schedule.to}, ${p.dailyLimit} a day, from ${
    chosen.length === 1 ? chosen[0] : `${chosen.length} mailboxes`
  }`;

  // Wizard (new campaign only): one group of sections at a time. Hidden sections still submit with the form.
  const formRef = useRef<HTMLFormElement>(null);
  const [stage, setStage] = useState(1);
  const [summary, setSummary] = useState<{ name: string; days: string; from: string; to: string; cap: string; accounts: number; tag: string } | null>(null);
  const show = (n: number) => !p.wizard || stage === n;
  const next = () => {
    const f = formRef.current;
    if (!f || !f.reportValidity()) return;
    if (stage === 2) {
      const d = new FormData(f);
      setSummary({
        name: String(d.get("name") ?? ""),
        days: d.getAll("days").map((v) => DAY_LABEL[String(v)] ?? String(v)).join(", ") || "no days chosen",
        from: String(d.get("from") ?? ""),
        to: String(d.get("to") ?? ""),
        cap: String(d.get("daily_limit") ?? ""),
        accounts: d.getAll("accounts").length,
        tag: String(d.get("ghl_tag") ?? ""),
      });
    }
    setStage(stage + 1);
    window.scrollTo({ top: 0 });
  };

  return (
    <form ref={formRef} action={p.action} onInput={() => setDirty(true)} className="flex max-w-3xl flex-col gap-6">
      {p.wizard && (
        <ol className="flex gap-6 text-sm">
          {WIZARD_STEPS.map((label, i) => (
            <li key={label} className={`flex items-center gap-2 ${stage === i + 1 ? "font-medium text-ink" : stage > i + 1 ? "text-go" : "text-muted"}`}>
              <span className={`num flex h-5 w-5 items-center justify-center rounded-full border text-xs ${stage === i + 1 ? "border-ink" : stage > i + 1 ? "border-go bg-go text-white" : "border-line"}`}>{i + 1}</span>
              {label}
            </li>
          ))}
        </ol>
      )}

      <div hidden={!show(1)} className="flex flex-col gap-6">
      <section className="card flex flex-col gap-4 p-5">
        <div>
          <label className="label" htmlFor="name">Campaign name</label>
          <input id="name" name="name" required defaultValue={p.name} readOnly={!p.managed} className="field" placeholder="e.g. HR leaders, autumn wellbeing series" />
        </div>
      </section>

      {p.managed && (
        <section className="card flex flex-col gap-4 p-5">
          <div>
            <h2 className="font-semibold">Sequence</h2>
            <p className="text-sm text-muted">
              Each email is either your own, sent exactly as designed, or written by the AI for each contact. Follow-ups are sent as replies in the same
              thread, unless you give one its own subject. Every email waits for your approval.
            </p>
          </div>
          {steps.map((s, i) => (
            <div key={s.uid} className="flex flex-col gap-2 rounded-md border border-line p-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium">
                  {i === 0 ? "Email 1" : `Follow-up ${i + 1}`}
                  {effectiveHold > 0 && i >= effectiveHold && (
                    <span className="ml-2 rounded bg-wait-soft px-1.5 py-0.5 text-xs font-medium text-wait">on hold</span>
                  )}
                </span>
                <div className="flex items-center gap-3">
                  <div className="flex rounded-md border border-line p-0.5 text-xs">
                    {(["fixed", "ai"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => update(i, { mode: m })}
                        className={`rounded px-2.5 py-1 ${(s.mode ?? "ai") === m ? "bg-ink text-paper" : "text-muted hover:text-ink"}`}
                      >
                        {m === "fixed" ? "My email" : "AI writes"}
                      </button>
                    ))}
                  </div>
                  {steps.length > 1 && (
                    <button type="button" className="text-xs text-muted hover:text-bad" onClick={() => setSteps(steps.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  )}
                </div>
              </div>
              <input type="hidden" name={`step_${i + 1}_mode`} value={s.mode ?? "ai"} />
              {s.mode === "fixed" ? (
                <>
                  {i === 0 ? (
                    <input
                      name={`step_${i + 1}_subject`}
                      className="field font-medium"
                      placeholder="Subject line (merge fields work here too)"
                      required
                      value={s.subject ?? ""}
                      onChange={(e) => update(i, { subject: e.target.value })}
                    />
                  ) : i < p.lockedLive && !s.subject?.trim() ? (
                    <>
                      <input type="hidden" name={`step_${i + 1}_subject`} value="" />
                      <p className="text-xs text-muted">Sent as a reply in the same thread. Contacts already have this follow-up, so it can&apos;t be given its own subject now.</p>
                    </>
                  ) : (
                    <div className="flex flex-col gap-1">
                      <input
                        name={`step_${i + 1}_subject`}
                        className="field font-medium"
                        aria-label={`Subject of follow-up ${i + 1}`}
                        placeholder="Subject line (optional)"
                        required={i < p.lockedLive}
                        value={s.subject ?? ""}
                        onChange={(e) => update(i, { subject: e.target.value })}
                      />
                      <p className="text-xs text-muted">
                        {s.subject?.trim() ? "Sent as a new email with this subject, in its own thread." : "No subject: sent as a reply in the same thread."}
                      </p>
                    </div>
                  )}
                  <EmailEditor name={`step_${i + 1}_body`} initial={s.body ?? ""} subject={s.subject} first={i === 0} />
                  <input type="hidden" name={`step_${i + 1}_instructions`} value={s.instructions || "Client's own email"} />
                </>
              ) : (
                <>
                  <textarea
                    name={`step_${i + 1}_instructions`}
                    rows={2}
                    className="field"
                    placeholder="What should this email do?"
                    value={s.instructions}
                    onChange={(e) => update(i, { instructions: e.target.value })}
                  />
                  {i > 0 && i < p.lockedLive && (
                    <>
                      {s.new_subject && <input type="hidden" name={`step_${i + 1}_new_subject`} value="1" />}
                      <p className="text-xs text-muted">
                        {s.new_subject ? "Sent as a new email with its own subject." : "Sent as a reply in the same thread."} Contacts already have this follow-up, so this can&apos;t change now.
                      </p>
                    </>
                  )}
                  {i > 0 && i >= p.lockedLive && (
                    <label className="flex items-center gap-2 text-sm text-muted">
                      <input
                        type="checkbox"
                        name={`step_${i + 1}_new_subject`}
                        checked={!!s.new_subject}
                        onChange={(e) => update(i, { new_subject: e.target.checked })}
                      />
                      Send as a new email with its own subject, instead of a reply in the same thread
                    </label>
                  )}
                </>
              )}
              {i < steps.length - 1 ? (
                <label className="flex items-center gap-2 text-sm text-muted">
                  Wait
                  <input
                    type="number"
                    min={0}
                    name={`step_${i + 1}_delay`}
                    value={s.delay_days}
                    onChange={(e) => update(i, { delay_days: Number(e.target.value) })}
                    className="field w-20"
                  />
                  days, then send follow-up {i + 2}
                </label>
              ) : (
                <input type="hidden" name={`step_${i + 1}_delay`} value={0} />
              )}
            </div>
          ))}
          {steps.length < 6 && (
            <button type="button" className="btn self-start" onClick={() => setSteps([...steps, { delay_days: 3, instructions: "", mode: "ai", uid: Math.max(0, ...steps.map((x) => x.uid)) + 1 }])}>
              + Add follow-up
            </button>
          )}
          <div className="flex flex-col gap-1 rounded-md border border-dashed border-wait/50 bg-wait-soft/40 p-3">
            <input type="hidden" name="hold_after" value={effectiveHold} />
            {p.lockedLive ? (
              <p className="text-sm">
                {steps.length > p.lockedLive ? (
                  <>Emails 1-{p.lockedLive} are already being sent. Emails {p.lockedLive + 1}-{steps.length} are <strong>on hold</strong> until you release them from the campaign page.</>
                ) : (
                  <>All {p.lockedLive} emails are already being sent. Add one here and it&apos;s held until you release it from the campaign page.</>
                )}
              </p>
            ) : (
              <label className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">Hold</span>
                <select className="field" style={{ width: "auto" }} value={effectiveHold} onChange={(e) => setHold(Number(e.target.value))}>
                  <option value={0}>No hold: send every step automatically</option>
                  {steps.slice(0, -1).map((_, i) => (
                    <option key={i} value={i + 1}>After email {i + 1}: wait for my next emails</option>
                  ))}
                </select>
              </label>
            )}
            <p className="text-xs text-muted">
              A hold stops the sequence after that step. Leads get the steps before it; the steps after it can stay unfinished until your
              client has written them. Then use <strong>Release hold</strong> on the campaign page: the next emails are written for every
              lead still in play, you approve them, and they&apos;re added to the sending platform.
            </p>
          </div>
          <p className="text-xs text-muted">Changing the sequence later only affects emails prepared after the change.</p>
        </section>
      )}
      </div>

      <div hidden={!show(2)} className="flex flex-col gap-6">
      {p.managed && (
        <section className="card flex flex-col gap-3 p-5">
          <div>
            <h2 className="font-semibold">Contacts from Nexus Portal</h2>
            <p className="text-sm text-muted">
              Link this campaign to a Nexus Portal tag. Every 30 minutes (or when you click Sync now), contacts who have the tag (and aren&apos;t on Do-Not-Disturb) join the
              campaign, their emails are prepared, and they wait on the Approve tab.
            </p>
          </div>
          {p.ghlTags === null ? (
            <p className="text-sm text-muted">Connect this client&apos;s Nexus Portal in Settings first.</p>
          ) : (
            <div>
              <label className="label" htmlFor="ghl_tag">Nexus Portal tag</label>
              <input id="ghl_tag" name="ghl_tag" list="ghl-tags" defaultValue={p.ghlTag ?? ""} className="field" placeholder="e.g. cold-email-q4 (leave blank to add leads by hand)" />
              <datalist id="ghl-tags">{p.ghlTags.map((t) => <option key={t} value={t} />)}</datalist>
            </div>
          )}
        </section>
      )}

      {/* Editing: folded to one line, opened only to change it. Its fields still save while folded. */}
      <details className="card group p-5" open={p.wizard || undefined}>
        <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 className="font-semibold">Sending</h2>
          {!p.wizard && (
            <span className="text-sm text-muted">
              {sendingSummary}
              {(warmingTicked.length > 0 || restingTicked.length > 0) && <span className="text-wait"> · check the mailboxes</span>}
              <span className="ml-2 text-ink underline group-open:hidden">Change</span>
            </span>
          )}
        </summary>
        <div className="mt-4 flex flex-col gap-4">
        <div>
          <span className="label">Days</span>
          <div className="flex gap-2">
            {DAYS.map((d) => (
              <label key={d.v} className="flex items-center gap-1 text-sm">
                <input type="checkbox" name="days" value={d.v} defaultChecked={p.schedule.days.includes(d.v)} />
                {d.l}
              </label>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-4 gap-4">
          <div>
            <label className="label" htmlFor="from">From</label>
            <input id="from" name="from" type="time" defaultValue={p.schedule.from} className="field" />
          </div>
          <div>
            <label className="label" htmlFor="to">To</label>
            <input id="to" name="to" type="time" defaultValue={p.schedule.to} className="field" />
          </div>
          <div className="col-span-2">
            <label className="label" htmlFor="timezone">Timezone</label>
            <select id="timezone" name="timezone" defaultValue={p.schedule.timezone} className="field">
              {INSTANTLY_TIMEZONES.map((t) => (
                <option key={t} value={t}>{t === "Europe/Isle_of_Man" ? "UK time (Europe/Isle_of_Man)" : t}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-4 gap-4">
          <div>
            <label className="label" htmlFor="daily_limit">Daily cap</label>
            <input id="daily_limit" name="daily_limit" type="number" min={1} defaultValue={p.dailyLimit} className="field" />
            <p className="mt-1 text-xs text-muted">Emails a day for the whole campaign, shared across the mailboxes below.</p>
          </div>
          <label className="col-span-3 flex items-end gap-2 pb-2 text-sm">
            <input type="checkbox" name="stop_on_reply" defaultChecked={p.stopOnReply} disabled={!p.managed} />
            Stop the sequence for a lead when they reply
          </label>
        </div>
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="label">Send from</span>
            {p.mailboxes.length > 1 && (
              <span className="flex gap-3 text-xs">
                <button
                  type="button"
                  className="underline"
                  onClick={() => setChosen(p.mailboxes.filter((m) => m.healthy).map((m) => m.email))}
                >
                  Tick all that can send
                </button>
                <button type="button" className="text-muted underline" onClick={() => setChosen([])}>Clear</button>
              </span>
            )}
          </div>
          {p.mailboxes.length === 0 ? (
            <p className="text-sm text-muted">No mailboxes yet. Use &quot;Check&quot; in Settings to pull them from the sending platform.</p>
          ) : (
            <div className="grid grid-cols-2 gap-1">
              {p.mailboxes.map((m) => (
                <label key={m.email} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="accounts"
                    value={m.email}
                    checked={chosen.includes(m.email)}
                    onChange={(e) => setChosen(e.target.checked ? [...chosen, m.email] : chosen.filter((x) => x !== m.email))}
                  />
                  <span className="font-mono text-xs">{m.email}</span>
                  {m.note && (
                    <span className={`text-xs ${m.note === "not connected" ? "text-bad" : m.healthy ? "text-info" : "text-wait"}`} title={m.reason ?? undefined}>
                      {m.note}
                    </span>
                  )}
                </label>
              ))}
            </div>
          )}
          {warmingTicked.length > 0 && (
            <p className="mt-2 rounded-md border border-wait/40 bg-wait-soft/40 px-3 py-2 text-xs" role="status">
              <strong>
                {warmingTicked.map((m) => `${m.email} is on day ${m.warmingDay} of 14`).join(", ")} of warmup.
              </strong>{" "}
              You can send from {warmingTicked.length === 1 ? "it" : "them"}, but emails from a new mailbox are more likely to land in spam, and that
              can hurt its domain for a long time. If you go ahead, keep the daily cap low (5 to 10).
            </p>
          )}
          {restingTicked.length > 0 && (
            <p className="mt-2 rounded-md border border-wait/40 bg-wait-soft/40 px-3 py-2 text-xs" role="status">
              <strong>{restingTicked.map((m) => m.email).join(", ")} {restingTicked.length === 1 ? "is" : "are"} resting.</strong>{" "}
              {allResting
                ? "Nothing else ticked can send, so this campaign will wait and start by itself when a mailbox is back. If you'd rather not wait, choose Send anyway on the campaign once it's waiting."
                : `The campaign sends from the others meanwhile, and ${restingTicked.length === 1 ? "it joins" : "they join"} by ${restingTicked.length === 1 ? "itself" : "themselves"} once healthy.`}
            </p>
          )}
          {otherNotReady.length > 0 && (
            <p className="mt-2 text-xs text-wait">
              Not ready to send yet: {otherNotReady.map((m) => `${m.email} (${m.note || "not ready"})`).join(", ")}. They send as soon as the sending platform can use them.
            </p>
          )}
        </div>
        <div>
          <label className={`flex items-start gap-2 text-sm ${oneProvider && !p.matchEsp ? "text-muted" : ""}`}>
            <input type="checkbox" name="match_esp" defaultChecked={p.matchEsp} className="mt-0.5" />
            <span>
              Pair like with like: Google mailboxes write to Google recipients, Microsoft to Microsoft (the sending platform&apos;s ESP matching)
              {oneProvider && (
                <span className="block text-xs text-wait">
                  Every mailbox chosen here is {oneProvider === "other" ? "the same kind" : oneProvider === "google" ? "Google" : "Microsoft"}, so turning this
                  on would hold back every contact on a different provider. Leave it off unless you add mailboxes of the other kind.
                </span>
              )}
            </span>
          </label>
        </div>
        </div>
      </details>

      </div>

      {p.wizard && stage === 3 && summary && (
        <section className="card flex flex-col gap-3 p-5">
          <h2 className="font-semibold">Check and create</h2>
          <dl className="grid grid-cols-[160px_1fr] gap-y-2 text-sm">
            <dt className="text-muted">Name</dt><dd>{summary.name}</dd>
            <dt className="text-muted">Sequence</dt>
            <dd>{steps.length === 1 ? "One email" : `${steps.length} emails`}: {steps.map((s, i) => `${i === 0 ? "Email 1" : `Follow-up ${i + 1}`} (${s.mode === "fixed" ? "your own" : "AI-written"})`).join(", ")}</dd>
            <dt className="text-muted">Contacts</dt><dd>{summary.tag ? `Everyone tagged "${summary.tag}" in the Nexus Portal, plus anyone you add` : "Added by you after creating (Nexus Portal tag, CSV or typed in)"}</dd>
            <dt className="text-muted">Sends on</dt><dd>{summary.days}, {summary.from} to {summary.to}</dd>
            <dt className="text-muted">Daily cap</dt><dd>{summary.cap} emails a day, from {summary.accounts} {summary.accounts === 1 ? "mailbox" : "mailboxes"}</dd>
          </dl>
          <p className="text-xs text-muted">Nothing is sent until you approve the email and press Start sending.</p>
        </section>
      )}

      {/* Pinned to the bottom of the screen, so saving never needs a scroll to the end of the form. */}
      <div
        className={`sticky bottom-0 z-10 flex items-center gap-3 border-t py-3 ${
          !p.wizard && dirty ? "border-line bg-paper" : "border-transparent bg-paper/90"
        }`}
      >
        {!p.wizard && dirty && <span className="text-sm text-wait">Unsaved changes</span>}
        {p.wizard && stage > 1 && <button type="button" className="btn" onClick={() => setStage(stage - 1)}>Back</button>}
        {p.wizard && stage < 3 ? (
          <button type="button" className="btn-go" onClick={next}>Next</button>
        ) : (
          <SubmitButton className="btn-go" pendingLabel={p.wizard ? "Creating…" : "Saving…"}>{p.submitLabel}</SubmitButton>
        )}
      </div>
    </form>
  );
}
