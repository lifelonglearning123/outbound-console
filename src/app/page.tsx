import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all, get, getSetting } from "@/lib/db";
import { listClients } from "@/lib/clients";
import { funnelFor } from "@/lib/stats";
import { ago, nowMs } from "@/lib/format";
import { Funnel } from "@/components/Funnel";
import { SendTimeline } from "@/components/SendTimeline";
import { sendNotice } from "@/lib/sendNotice";
import { SyncButton } from "@/components/SyncButton";
import { CreditLine } from "@/components/CreditLine";
import { BILLING_URL, checksLeft, creditLevel, creditsFor, type Credits } from "@/lib/credits";

type ClientRow = {
  id: number; name: string; key_status: string | null; key_message: string | null;
  active: number; review: number; approved: number; sent_today: number; replies_7d: number; interested_7d: number; mailboxes_bad: number;
};

export const metadata = { title: "Dashboard" };

export default async function OverviewPage() {
  const u = await requireUser();
  // Client logins work inside their own client; this cross-client page is for admins.
  if (u.role !== "admin") redirect(u.clientIds.length ? `/clients/${u.clientIds[0]}/campaigns` : "/account");
  const clients = await listClients();
  const today = new Date().toISOString().slice(0, 10);
  const week = new Date(nowMs() - 7 * 86400_000).toISOString();
  const rows = await all<ClientRow>(
    `SELECT c.id, c.name, c.key_status, c.key_message,
       (SELECT COUNT(*) FROM campaigns x WHERE x.client_id = c.id AND x.status = 'active') active,
       (SELECT COUNT(*) FROM leads l WHERE l.client_id = c.id AND l.stage = 'review') review,
       (SELECT COUNT(*) FROM leads l WHERE l.client_id = c.id AND l.stage = 'approved') approved,
       (SELECT COALESCE(SUM(sent),0) FROM daily_stats d WHERE d.client_id = c.id AND d.date = ?) sent_today,
       (SELECT COUNT(*) FROM emails e WHERE e.client_id = c.id AND e.direction = 'in' AND e.sent_at >= ?) replies_7d,
       (SELECT COUNT(*) FROM emails e WHERE e.client_id = c.id AND e.direction = 'in' AND e.interest = 'interested' AND e.sent_at >= ?) interested_7d,
       (SELECT COUNT(*) FROM mailboxes m WHERE m.client_id = c.id AND (m.status != 1 OR m.rested_at IS NOT NULL)) mailboxes_bad
     FROM clients c WHERE c.archived = 0 ORDER BY lower(c.name)`,
    today, week, week,
  );

  const attention = {
    review: rows.reduce((a, r) => a + r.review, 0),
    approved: rows.reduce((a, r) => a + r.approved, 0),
    replies: (await get<{ n: number }>("SELECT COUNT(*) n FROM emails WHERE direction = 'in' AND is_unread = 1 AND (interest IS NULL OR interest IN ('interested','not_now','other'))"))?.n ?? 0,
    paused: (await get<{ n: number }>("SELECT COUNT(*) n FROM mailboxes WHERE auto_paused_at IS NOT NULL AND status != 1"))?.n ?? 0,
    resting: (await get<{ n: number }>("SELECT COUNT(*) n FROM mailboxes WHERE rested_at IS NOT NULL AND status = 1"))?.n ?? 0,
    idle: await all<{ id: number; client_id: number; name: string; not_sending: string }>(
      "SELECT id, client_id, name, not_sending FROM campaigns WHERE status = 'active' AND not_sending IS NOT NULL",
    ),
    broken: rows.filter((r) => r.key_status === "error"),
  };

  if (clients.length === 0) {
    return (
      <div className="mx-auto mt-24 flex max-w-md flex-col items-center gap-3 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">Outbound Console</h1>
        <p className="text-sm text-muted">Add your first client with their sending platform API key to see campaigns, mailboxes and replies here.</p>
        <Link href="/clients/new" className="btn-go">Add a client</Link>
      </div>
    );
  }

  // The sending platform's credit balance, once per workspace (clients can share one). Admins only: this page is.
  const workspaces = new Map<string, { names: string[]; credits: Credits }>();
  for (const c of clients) {
    const cr = await creditsFor(c.id);
    if (!cr) continue;
    const key = cr.workspace ?? c.instantly_workspace_id ?? `client-${c.id}`;
    const w = workspaces.get(key);
    if (w) w.names.push(c.name);
    else workspaces.set(key, { names: [c.name], credits: cr });
  }
  const balances = [...workspaces.values()].map((w) => ({ ...w, level: creditLevel(w.credits), who: workspaces.size > 1 ? `${w.names.join(" and ")}: ` : "" }));

  const items = [
    ...balances.flatMap((b) =>
      b.level === "out"
        ? [{ href: BILLING_URL, tone: "bad", text: `${b.who}No check credits left, so new contacts can't be checked. Buy credits` }]
        : b.level === "low"
          ? [{ href: BILLING_URL, tone: "wait", text: `${b.who}Only ${b.credits.available!.toLocaleString("en-GB")} check credits left (about ${checksLeft(b.credits).toLocaleString("en-GB")} checks). Buy more` }]
          : [],
    ),
    attention.review > 0 && { href: "/approvals", tone: "wait", text: `${attention.review} leads waiting for email approval` },
    attention.approved > 0 && { href: "/approvals", tone: "go", text: `${attention.approved} approved leads not yet sent to the sending platform` },
    attention.replies > 0 && { href: "/inbox", tone: "wait", text: `${attention.replies} unread replies need a look` },
    attention.paused > 0 && { href: "/mailboxes", tone: "bad", text: `${attention.paused} mailboxes paused by the old health rules have stopped warming up: bring them back` },
    attention.resting > 0 && { href: "/mailboxes", tone: "wait", text: `${attention.resting} mailboxes resting out of campaigns while they recover` },
    ...attention.idle.flatMap((c) => {
      const why = sendNotice(null, c.not_sending);
      return why ? [{ href: `/clients/${c.client_id}/campaigns/${c.id}`, tone: "wait", text: `"${c.name}": ${why.text}` }] : [];
    }),
    ...attention.broken.map((c) => ({ href: `/clients/${c.id}/settings`, tone: "bad", text: `${c.name}: ${c.key_message ?? "Sending platform connection problem"}` })),
  ].filter(Boolean) as { href: string; tone: string; text: string }[];

  const toneClass: Record<string, string> = {
    wait: "border-wait/30 bg-wait-soft text-wait",
    go: "border-go/30 bg-go-soft text-go",
    bad: "border-bad/30 bg-bad-soft text-bad",
  };

  return (
    <div className="flex flex-col gap-6">
      <header className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <p className="text-sm text-muted">All clients, last 30 days.</p>
          {balances.filter((b) => b.level === "ok" || b.level === "unknown").map((b, i) => (
            <CreditLine key={i} credits={b.credits} />
          ))}
        </div>
        <SyncButton lastSync={ago(await getSetting("last_sync_all", "") || null)} />
      </header>

      {items.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {items.map((i, n) => (
            <Link key={n} href={i.href} className={`rounded-md border px-3 py-2 text-sm hover:opacity-90 ${toneClass[i.tone]}`}>
              {i.text} →
            </Link>
          ))}
        </div>
      )}

      <Funnel data={await funnelFor(null, 30)} />

      <section className="flex flex-col gap-2">
        <h2 className="font-semibold">Clients</h2>
        <div className="card overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-paper text-left text-xs uppercase tracking-wide text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Client</th>
                <th className="px-3 py-2 text-right font-medium">Active campaigns</th>
                <th className="px-3 py-2 text-right font-medium">To review</th>
                <th className="px-3 py-2 text-right font-medium">Sent today</th>
                <th className="px-3 py-2 text-right font-medium">Replies 7d</th>
                <th className="px-3 py-2 text-right font-medium">Interested 7d</th>
                <th className="px-3 py-2 text-right font-medium">Mailboxes out</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-line">
                  <td className="px-3 py-2">
                    <Link href={`/clients/${r.id}/campaigns`} className="font-medium hover:underline">{r.name}</Link>
                    {r.key_status !== "ok" && <span className="ml-2 text-xs text-bad">{r.key_status === "error" ? "connection problem" : "not connected"}</span>}
                  </td>
                  <td className="num px-3 py-2 text-right">{r.active}</td>
                  <td className={`num px-3 py-2 text-right ${r.review ? "font-semibold text-wait" : ""}`}>{r.review}</td>
                  <td className="num px-3 py-2 text-right">{r.sent_today}</td>
                  <td className="num px-3 py-2 text-right">{r.replies_7d}</td>
                  <td className={`num px-3 py-2 text-right ${r.interested_7d ? "font-semibold text-go" : ""}`}>{r.interested_7d}</td>
                  <td className={`num px-3 py-2 text-right ${r.mailboxes_bad ? "text-bad" : ""}`}>{r.mailboxes_bad}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Sending now</h2>
          <Link href="/timeline" className="text-sm text-muted hover:text-ink">Full timeline →</Link>
        </div>
        <SendTimeline clientId={null} pastHours={12} futureHours={12} />
      </section>
    </div>
  );
}
