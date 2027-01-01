import type { NextRequest } from "next/server";
import { requireClientAccess } from "@/lib/auth";
import { requireClient } from "@/lib/clients";
import { getCampaign } from "@/lib/campaigns";
import { csvResponse, fileSlug } from "@/lib/csv";
import { buildReport, dailyByCampaign } from "@/lib/report";

const rate = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "");

/**
 * The Stats page's figures as CSV: /clients/2/stats/export?range=365d&campaign=18. One row per campaign and day with
 * anything to show, so a spreadsheet can total it by day, by campaign or by month.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/clients/[id]/stats/export">) {
  const clientId = Number((await ctx.params).id);
  await requireClientAccess(clientId); // only admins and this client's own logins
  const client = await requireClient(clientId);
  const sp = req.nextUrl.searchParams;
  const campaignId = Number(sp.get("campaign")) || null;
  const campaign = campaignId ? await getCampaign(campaignId) : null;
  if (campaignId && campaign?.client_id !== clientId) return new Response("Campaign not found", { status: 404 });
  // The same period the page shows, worked out the same way.
  const { range } = await buildReport(clientId, sp.get("range") ?? undefined, campaignId);
  const rows = await dailyByCampaign({ clientId, campaignId }, range);
  const name = fileSlug([client.name, campaign?.name].filter(Boolean).join(" "));
  return csvResponse(
    `${name}-stats-${range.from}-to-${range.to}.csv`,
    ["Date", "Campaign", "People first emailed", "Emails sent", "Opened", "Replies", "Reply rate", "Interested replies"],
    rows.map((r) => [r.date, r.campaign, r.contacted, r.sent, r.opened, r.replied, rate(r.replied, r.contacted), r.positive]),
  );
}
