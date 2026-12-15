import "server-only";
import { getSetting, setSetting } from "./db";
import type { InstantlyClient } from "./instantly";

/**
 * The sending platform's credit balance. Every address check spends a quarter of a credit, so at 0 new contacts wait
 * unchecked. Read from its billing API on each sync and kept per client (clients sharing a workspace share one balance).
 * Admins only: clients never see the balance, only that checks are waiting.
 */

export type Credits = {
  available: number | null;
  total: number | null;
  plan: string | null;
  workspace: string | null; // to show a shared workspace's balance once
  at: string;
  error?: string;
};

export const CHECK_COST = 0.25;
/** Below this (about 200 checks) a big import would stall part-way. */
export const LOW_CREDITS = 50;
export const BILLING_URL = "https://app.instantly.ai/app/settings/billing";

const key = (clientId: number) => `credits_${clientId}`;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Sync step: read the balance. A failure keeps the last known figure and notes why, without failing the sync. */
export async function refreshCredits(clientId: number, api: InstantlyClient): Promise<void> {
  const at = new Date().toISOString();
  try {
    const p = await api.planDetails();
    const c = p.subscriptions?.credits;
    const fresh: Credits = { available: num(c?.available_credits), total: num(c?.total_credits), plan: c?.plan_name ?? null, workspace: p.organization_id ?? null, at };
    await setSetting(key(clientId), JSON.stringify(fresh));
    // The Nexus status endpoint reports this one; keep it current between address checks.
    if (fresh.available !== null) await setSetting(`verify_credits_${clientId}`, String(fresh.available));
  } catch (e) {
    const last = await creditsFor(clientId);
    await setSetting(key(clientId), JSON.stringify({ ...(last ?? { available: null, total: null, plan: null, workspace: null }), at, error: (e as Error).message }));
  }
}

export async function creditsFor(clientId: number): Promise<Credits | null> {
  try {
    return JSON.parse(await getSetting(key(clientId), "")) as Credits;
  } catch {
    return null;
  }
}

export type CreditLevel = "out" | "low" | "ok" | "unknown";

export function creditLevel(c: Credits | null): CreditLevel {
  if (!c || c.available === null) return "unknown";
  if (c.available < CHECK_COST) return "out";
  return c.available < LOW_CREDITS ? "low" : "ok";
}

/** How many address checks a balance pays for. */
export const checksLeft = (c: Credits) => Math.floor((c.available ?? 0) / CHECK_COST);

/**
 * Why address checks stopped (verify.ts), as each reader should see it: admins get the cause and the fix; clients only
 * hear that their contacts are waiting, never about credits or keys they can't do anything about.
 */
export function verifyProblemFor(message: string, isAdmin: boolean): string {
  return isAdmin ? message : "New contacts are waiting for their address check. Your account manager is sorting it out.";
}
