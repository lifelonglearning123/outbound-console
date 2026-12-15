import { BILLING_URL, checksLeft, creditLevel, type Credits } from "@/lib/credits";

const n = (v: number) => v.toLocaleString("en-GB", { maximumFractionDigits: 2 });

/** Admins only: the sending platform's credit balance in address checks, with a way to buy more when it runs out. */
export function CreditLine({ credits }: { credits: Credits }) {
  const level = creditLevel(credits);
  if (level === "unknown") {
    return credits.error ? <p className="text-xs text-muted">Check credits: couldn&apos;t read the balance from the sending platform.</p> : null;
  }
  const buy = (
    <a href={BILLING_URL} target="_blank" rel="noopener noreferrer" className="font-medium underline">
      {level === "out" ? "Buy credits" : "Buy more"} ↗<span className="sr-only"> (opens the sending platform in a new tab)</span>
    </a>
  );
  if (level === "out") {
    return <p className="text-sm text-bad">No check credits left, so new contacts can&apos;t be checked. {buy}</p>;
  }
  const line = (
    <>
      Check credits left: <span className="num">{n(credits.available!)}</span> (about <span className="num">{n(checksLeft(credits))}</span> checks)
    </>
  );
  return level === "low" ? <p className="text-sm text-wait">{line}. {buy}</p> : <p className="text-xs text-muted">{line}</p>;
}
