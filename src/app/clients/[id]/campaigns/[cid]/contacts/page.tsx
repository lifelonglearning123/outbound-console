import { requireClientAccess } from "@/lib/auth";
import { notFound } from "next/navigation";
import Link from "next/link";
import { after } from "next/server";
import { all, get, getSetting } from "@/lib/db";
import { getCampaign, isNexus, liveSteps } from "@/lib/campaigns";
import { requireClient } from "@/lib/clients";
import { verifyLeads, writeEmails } from "@/app/leads/actions";
import { runVerifier, uncheckedCount } from "@/lib/verify";
import { verificationReport, groupLeads, runVerificationActions } from "@/lib/verifyReport";
import { LeadImporter } from "@/components/LeadImporter";
import { VerificationGroups } from "@/components/VerificationGroups";
import { AutoRefresh } from "@/components/AutoRefresh";
import { SubmitButton } from "@/components/SubmitButton";
import { detectMailDomains, GATEWAY_LABEL, uncheckedDomains, type Gateway } from "@/lib/mailhost";
import { heldNotYetEmailed } from "@/lib/push";
import { setGatewayHold, takeBackHeld, testFilter } from "@/app/leads/actions";
import { filterEvidence } from "@/lib/deliverability";
import { creditLevel, creditsFor, verifyProblemFor } from "@/lib/credits";
import { CreditLine } from "@/components/CreditLine";

const ADVICE_TONE: Record<string, string> = { go: "text-go", wait: "text-wait", bad: "text-bad", info: "text-info", muted: "text-muted" };
import { ConfirmButton } from "@/components/ConfirmButton";
import { PeopleList } from "@/components/PeopleList";
import { HashOpen } from "@/components/HashOpen";

const n = (v: number) => v.toLocaleString("en-GB");

/** Contacts tab: add people; every address is checked on arrival; find, filter, download or remove anyone in the campaign. */
export default async function CampaignContactsPage({ params, searchParams }: PageProps<"/clients/[id]/campaigns/[cid]/contacts">) {
  const { id, cid } = await params;
  const clientId = Number(id);
  const user = await requireClientAccess(clientId); // only admins and this client's own logins
  const isAdmin = user.role === "admin";
  const c = await getCampaign(Number(cid));
  if (!c || c.client_id !== clientId) notFound();
  // Run from Nexus: people arrive from Nexus, and Nexus writes and approves their emails.
  const nexus = isNexus(c);
  const client = await requireClient(clientId);
  const sp = await searchParams;
  const errorCount = (await get<{ n: number }>("SELECT COUNT(*) n FROM leads WHERE campaign_id = ? AND stage = 'error' AND pushed_at IS NULL", c.id))?.n ?? 0;
  const stuckNew = (await get<{ n: number }>("SELECT COUNT(*) n FROM leads WHERE campaign_id = ? AND stage = 'new' AND verification IN ('verified', 'catch_all')", c.id))?.n ?? 0;

  // Address checks run by themselves; this is only for contacts added before that was true.
  const unchecked = await uncheckedCount(c.id);
  const report = await verificationReport(clientId, c.id);
  const verifyError = await getSetting(`verify_error_${clientId}`, "");
  const credits = isAdmin ? await creditsFor(clientId) : null; // the balance is for admins only
  if (report.checking > 0) after(runVerifier); // keep the job going while someone is watching
  if (report.portal.queued > 0) after(runVerificationActions);
  const lists = report.checked
    ? { verified: await groupLeads(clientId, "verified", c.id), catch_all: await groupLeads(clientId, "catch_all", c.id), invalid: await groupLeads(clientId, "invalid", c.id) }
    : { verified: [], catch_all: [], invalid: [] };

  if (await uncheckedDomains(c.id)) after(detectMailDomains); // who handles each company's email, looked up in the background
  // Send-safety per mail filter: who sits behind each, what happened so far, and whether this campaign sends to it.
  const gateways = await all<{ gateway: Gateway; contacts: number; held: number; emailed: number; bounced: number }>(
    `SELECT md.gateway, COUNT(*) contacts, COUNT(*) FILTER (WHERE l.stage = 'approved') held,
       COUNT(*) FILTER (WHERE l.last_sent_at IS NOT NULL) emailed, COUNT(*) FILTER (WHERE l.instantly_status = -1) bounced
     FROM leads l JOIN mail_domains md ON md.domain = split_part(l.email, '@', 2)
     WHERE l.campaign_id = ? AND md.gateway IS NOT NULL AND l.stage NOT IN ('rejected', 'removed')
     GROUP BY md.gateway ORDER BY 2 DESC`,
    c.id,
  );
  const pullable = await heldNotYetEmailed(c.id);
  const evidence = gateways.length ? await filterEvidence(clientId) : [];
  const base = `/clients/${clientId}/campaigns/${c.id}/contacts`;

  return (
    <div className="flex flex-col gap-6">
      <AutoRefresh active={report.checking > 0 || report.portal.queued > 0} />

      {/* 1. Add: first, because it's what this tab is for. */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]">
        {nexus ? (
          <div className="card flex flex-col gap-2 p-5 text-sm text-muted">
            <h2 className="font-semibold text-ink">People come from Nexus</h2>
            <p>Nexus adds people to this campaign, and every address is checked with the sending platform as soon as it arrives.</p>
            <p>Remove anyone you don&apos;t want emailed from the list below, or hold back a mail filter. Nexus writes each person&apos;s emails once their address passes, and they are only sent when Nexus hands them over.</p>
          </div>
        ) : (
          <LeadImporter clientId={clientId} campaigns={[{ id: c.id, name: c.name }]} campaignId={c.id} ghlTag={c.ghl_tag} hasGhl={Boolean(client.ghl_location_id && client.ghl_token)} />
        )}
        <div className="card flex flex-col gap-3 p-5">
          <details>
            <summary className="cursor-pointer font-semibold">What happens next</summary>
          {nexus ? (
            <ol className="flex flex-col gap-2 text-sm text-muted">
              <li><span className="font-medium text-ink">1. Checked.</span> Every address is checked with the sending platform as soon as it arrives. Invalid ones are set aside.</li>
              <li><span className="font-medium text-ink">2. Written in Nexus.</span> Contacts that pass get their emails from Nexus, reviewed there.</li>
              <li><span className="font-medium text-ink">3. Sent.</span> Nexus hands them over; held filters and problem companies are still kept back here.</li>
            </ol>
          ) : (
          <ol className="flex flex-col gap-2 text-sm text-muted">
            <li><span className="font-medium text-ink">1. Checked.</span> Every address is checked with the sending platform as soon as it arrives. Invalid ones are set aside.</li>
            <li><span className="font-medium text-ink">2. Prepared.</span> Contacts that pass get their copy of the email, with their name and company filled in.</li>
            <li><span className="font-medium text-ink">3. Ready to send.</span> Verified contacts wait for your go on the Approve tab; unconfirmed ones are your call.</li>
          </ol>
          )}
          </details>
          {verifyError && report.checking > 0 && <p className="text-sm text-bad">{verifyProblemFor(verifyError, isAdmin)}</p>}
          {/* At 0 the alert at the top of the page says so; this line is the balance and the "running low" nudge. */}
          {credits && creditLevel(credits) !== "out" && <CreditLine credits={credits} />}
          {unchecked > 0 && (
            <form action={verifyLeads.bind(null, c.id)} className="flex flex-col gap-1">
              <SubmitButton pendingLabel="Starting…">Check {n(unchecked)} added before checks were automatic</SubmitButton>
            </form>
          )}
          {!nexus && (stuckNew > 0 || errorCount > 0) && (
            <div className="flex flex-wrap gap-2">
              {stuckNew > 0 && <form action={writeEmails.bind(null, c.id, false)}><SubmitButton pendingLabel="Starting…">Prepare {n(stuckNew)} emails</SubmitButton></form>}
              {errorCount > 0 && <form action={writeEmails.bind(null, c.id, true)}><SubmitButton pendingLabel="Starting…">Retry {n(errorCount)} that failed</SubmitButton></form>}
            </div>
          )}
        </div>
      </section>

      {/* 2. Results: folded to one line; open to tag or clean up each group. */}
      {report.checked > 0 && (
        <details className="card group p-4">
          <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 className="font-semibold">Address checks</h2>
            <span className="text-sm text-muted">
              {[
                report.counts.verified && `${n(report.counts.verified)} verified`,
                report.counts.catch_all && `${n(report.counts.catch_all)} unable to verify`,
                report.counts.invalid && `${n(report.counts.invalid)} invalid`,
              ].filter(Boolean).join(" · ")}
              <span className="ml-2 text-ink underline group-open:hidden">Tag or clean up</span>
            </span>
          </summary>
          <div className="mt-4">
            <VerificationGroups clientId={clientId} campaignId={c.id} report={report} lists={lists} />
          </div>
        </details>
      )}

      {/* 3. Mail filters: folded to one line; opens by itself when a link points here (#mail-filters). */}
      {gateways.length > 0 && (
        <details id="mail-filters" className="card group scroll-mt-40 p-4">
          <HashOpen id="mail-filters" />
          <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 className="font-semibold">Mail filters</h2>
            <span className="text-sm text-muted">
              {(() => {
                const paused = gateways.filter((g) => c.hold_gateways.includes(g.gateway));
                return paused.length
                  ? `${paused.map((g) => GATEWAY_LABEL[g.gateway] ?? g.gateway).join(", ")} paused${paused.some((g) => Number(g.held)) ? ` (${n(paused.reduce((a, g) => a + Number(g.held), 0))} held)` : ""}`
                  : "all sending normally";
              })()}
              <span className="ml-2 text-ink underline group-open:hidden">Change</span>
            </span>
          </summary>
          <div className="mt-3 flex flex-col gap-2">
          <header>
            <p className="text-sm text-muted">
              Some companies put a security filter in front of their email. If a filter doesn&apos;t trust your sending domain, it refuses
              the email and that counts as a bounce. While a filter is paused, its contacts aren&apos;t sent to: they stay approved and go
              out when you resume it. The advice comes from how each filter has done across all of {client.name}&apos;s campaigns; a
              test sends 10 of its waiting contacts so the result shows within a day or two.
            </p>
          </header>
          <div className="card overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-paper text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Filter</th>
                  <th className="px-3 py-2 text-right font-medium">Contacts</th>
                  <th className="px-3 py-2 text-right font-medium">Emailed</th>
                  <th className="px-3 py-2 text-right font-medium">Bounced</th>
                  <th className="px-3 py-2 font-medium">Sending</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {gateways.map((g) => {
                  const held = c.hold_gateways.includes(g.gateway);
                  const ev = evidence.find((e) => e.gateway === g.gateway);
                  const testable = held && Number(g.held) > 0 && ev && ev.advice.verdict !== "hold" && ev.advice.verdict !== "safe";
                  return (
                    <tr key={g.gateway} className="border-t border-line align-top">
                      <td className="px-3 py-2">
                        <div className="font-medium">{GATEWAY_LABEL[g.gateway] ?? g.gateway}</div>
                        {ev && <div className={`text-xs ${ADVICE_TONE[ev.advice.tone]}`}>{ev.advice.text}</div>}
                      </td>
                      <td className="num px-3 py-2 text-right">{n(Number(g.contacts))}</td>
                      <td className="num px-3 py-2 text-right">{n(Number(g.emailed))}</td>
                      <td className={`num px-3 py-2 text-right ${Number(g.bounced) ? "font-semibold text-bad" : ""}`}>{n(Number(g.bounced))}</td>
                      <td className={`px-3 py-2 text-xs font-medium ${held ? "text-wait" : "text-go"}`}>
                        {held ? `Paused${Number(g.held) ? `: ${n(Number(g.held))} approved and waiting` : ""}` : "Sending normally"}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {testable && (
                            <form action={testFilter.bind(null, c.id, g.gateway)}>
                              <SubmitButton className="btn text-xs" pendingLabel="Sending a test…">Send a test of {Math.min(10, Number(g.held))}</SubmitButton>
                            </form>
                          )}
                          <form action={setGatewayHold.bind(null, c.id, g.gateway, !held)}>
                            {held ? (
                              <ConfirmButton
                                className="btn text-xs"
                                message={
                                  Number(g.held)
                                    ? `Resume sending to ${GATEWAY_LABEL[g.gateway]}? The ${n(Number(g.held))} approved contacts waiting behind it are handed to the sender straight away.`
                                    : `Resume sending to ${GATEWAY_LABEL[g.gateway]}? Its contacts will be sent to as they're approved.`
                                }
                              >
                                {Number(g.held) ? `Resume and send ${n(Number(g.held))}` : `Resume ${GATEWAY_LABEL[g.gateway]}`}
                              </ConfirmButton>
                            ) : (
                              <SubmitButton className="btn text-xs" pendingLabel="Pausing…">Pause {GATEWAY_LABEL[g.gateway]}</SubmitButton>
                            )}
                          </form>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pullable > 0 && (
            <form action={takeBackHeld.bind(null, c.id)}>
              <SubmitButton pendingLabel="Taking them back…">
                Take {n(pullable)} contacts behind paused filters back out of the sending platform before they&apos;re emailed
              </SubmitButton>
            </form>
          )}
          </div>
        </details>
      )}

      {/* 4. Everyone: find, filter, download, remove */}
      <section id="people" className="flex scroll-mt-16 flex-col gap-2">
        <PeopleList
          scope={{ clientId, campaignId: c.id }}
          sp={sp}
          basePath={base}
          title="Everyone in this campaign"
          removable
          sequence={{ steps: c.steps.length, live: liveSteps(c), delays: c.steps.map((s) => s.delay_days) }}
          emptyText="No contacts yet. Add some above, from the Nexus Portal, a CSV file or by typing them in."
        />
      </section>
    </div>
  );
}
