import { htmlToText } from "./merge";

/**
 * A review of one email before it is sent: what could land it in spam or cost replies, each with what to do instead.
 * Pure rules (no AI, no network), so the campaign form runs it as the writer types. Advice only: nothing here stops a send.
 *   fix      -> likely to hurt delivery; worth changing
 *   consider -> a habit of emails that get replies; the writer's call
 */

export type Tip = { level: "fix" | "consider"; text: string };

export type EmailReview = { tips: Tip[]; words: number; links: number };

/** Words that spam filters weigh, most of all in a subject line. Matched as whole words. */
const TRIGGERS = [
  "free", "guarantee", "guaranteed", "act now", "limited time", "special offer", "offer", "discount", "winner", "urgent", "cash",
  "100%", "click here", "buy now", "risk-free", "risk free", "no obligation", "best price", "cheap", "bonus", "prize", "congratulations",
  "earn money", "double your", "once in a lifetime", "exclusive deal", "don't miss", "last chance",
];
const SHORTENERS = /\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|buff\.ly|rebrand\.ly|is\.gd|cutt\.ly|lnkd\.in)\//i;
const OPT_OUT = /unsubscribe|opt[ -]?out|no thanks|not interested|won'?t (email|contact|message)|stop (emailing|contacting)|remove you|take you off|don'?t want to hear/i;

const SEASONS: { name: string; words: RegExp; months: number[] }[] = [
  { name: "spring", words: /\bspring\b/i, months: [2, 3, 4] },
  { name: "summer", words: /\bsummer\b/i, months: [5, 6, 7] },
  { name: "autumn", words: /\bautumn\b/i, months: [8, 9, 10] },
  { name: "winter", words: /\bwinter\b/i, months: [11, 0, 1] },
];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const found = (text: string, phrases: string[]) =>
  phrases.filter((p) => new RegExp(`(^|[^a-z0-9])${p.replace(/[.*+?^${}()|[\]\\%]/g, "\\$&")}($|[^a-z0-9])`, "i").test(text));
const list = (xs: string[]) => xs.map((x) => `"${x}"`).join(", ");

/** `first` is the first email of the sequence (a follow-up in the same thread has no subject of its own). */
export function reviewEmail(e: { subject?: string; html: string; first: boolean; now?: Date }): EmailReview {
  const tips: Tip[] = [];
  const subject = (e.subject ?? "").trim();
  const text = htmlToText(e.html);
  // Merge fields are not words the reader sees as written; count them as one word each.
  const words = text ? text.replace(/\{\{[^}]*\}\}/g, "x").split(/\s+/).filter(Boolean).length : 0;
  const hrefs = [...e.html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]).filter((h) => !/^mailto:|^tel:/i.test(h));
  const bare = [...text.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi)].map((m) => m[0]);
  const links = new Set([...hrefs, ...bare].map((u) => u.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/+$/, "").toLowerCase())).size;
  const now = e.now ?? new Date();
  if (!text && !subject) return { tips, words, links };

  // ----- Subject -----
  if (subject) {
    if (subject.length > 60) {
      tips.push({ level: "fix", text: `The subject is ${subject.length} characters. Keep it under 60, ideally 3 to 6 words: long subjects are cut off on phones and read like marketing.` });
    }
    const hits = found(subject, TRIGGERS);
    if (hits.length) tips.push({ level: "fix", text: `The subject uses ${list(hits)}. Spam filters weigh sales words most in the subject line; say what it's about in plain words instead.` });
    if (/[A-Z]{4,}/.test(subject.replace(/\{\{[^}]*\}\}/g, ""))) tips.push({ level: "fix", text: "The subject has a word in capitals. Write it the way you'd write to a colleague." });
    if (/!/.test(subject)) tips.push({ level: "fix", text: "Take the exclamation mark out of the subject: it's a common spam signal." });
    if (/^(re|fwd?):/i.test(subject)) tips.push({ level: "fix", text: `Starting a first email with "${subject.slice(0, subject.indexOf(":") + 1)}" pretends there was a conversation. Filters and readers both mark it down.` });
  }

  // ----- Body -----
  if (text) {
    if (words > 150) tips.push({ level: "fix", text: `The email is ${words} words. Aim for 50 to 125: short emails from one person to another get more replies and fewer spam reports.` });
    else if (words < 20 && e.first) tips.push({ level: "consider", text: `The email is only ${words} words. Say who you are and why you're writing to them.` });

    if (SHORTENERS.test(e.html) || SHORTENERS.test(text)) tips.push({ level: "fix", text: "A shortened link (bit.ly and the like) hides where it goes, so many filters block it. Use the full address." });
    if (links > 1) tips.push({ level: "fix", text: `There are ${links} different links. Keep to one at most: each extra link makes it look more like a mailshot.` });
    else if (links === 1 && e.first) tips.push({ level: "consider", text: "There's a link in the first email. First emails with no link reach more inboxes; you can share it when they reply, or in a follow-up." });

    const bodyHits = found(text, TRIGGERS).filter((h) => !found(subject, [h]).length);
    if (bodyHits.length >= 2) tips.push({ level: "consider", text: `The email uses ${list(bodyHits.slice(0, 4))}. One is fine; several together read as a promotion.` });

    const bangs = (text.match(/!/g) ?? []).length;
    if (bangs > 1) tips.push({ level: "consider", text: `There are ${bangs} exclamation marks. One at most keeps it sounding like a person.` });
    if (/\b[A-Z]{5,}\b/.test(text.replace(/\{\{[^}]*\}\}/g, ""))) tips.push({ level: "consider", text: "There's a word in capitals in the email. Bold is enough if it needs emphasis." });

    const colours = new Set([...e.html.matchAll(/(?:^|[;"'\s])color\s*:\s*([^;"']+)/gi)].map((m) => m[1].trim().toLowerCase())).size;
    const sizes = new Set([...e.html.matchAll(/font-size\s*:\s*([^;"']+)/gi)].map((m) => m[1].trim().toLowerCase())).size;
    if (colours > 2 || sizes > 2) tips.push({ level: "consider", text: "The email mixes several text colours or sizes. Plain text in one style looks like a personal email, which is what reaches the inbox." });

    if (!/\{\{[^}]+\}\}/.test(`${subject} ${e.html}`)) {
      tips.push({ level: "consider", text: "Nothing in the email is personal to the reader. Add their first name or company with a merge field, so it isn't the same email to everyone." });
    }
    if (!/\?/.test(text)) tips.push({ level: "consider", text: "End with one simple question they can answer in a line. Replies are the strongest signal that keeps your emails out of spam." });
    if (e.first && !OPT_OUT.test(text)) {
      tips.push({ level: "consider", text: "Give an easy way to say no, such as \"Reply 'no thanks' and I won't email again\". People with no way out press Spam instead." });
    }

    // Wording tied to a time of year that has passed (an email written months ago and reused).
    for (const s of SEASONS) {
      if (s.words.test(`${subject} ${text}`) && !s.months.includes(now.getMonth())) {
        tips.push({ level: "consider", text: `The email mentions ${s.name}, and it's ${MONTHS[now.getMonth()]} now. Check the timing still reads right.` });
      }
    }
    const oldYear = [...`${subject} ${text}`.matchAll(/\b(20\d\d)\b/g)].map((m) => Number(m[1])).find((y) => y < now.getFullYear());
    if (oldYear) tips.push({ level: "consider", text: `The email mentions ${oldYear}. Check it's still current.` });
  }

  return { tips: tips.sort((a, b) => (a.level === b.level ? 0 : a.level === "fix" ? -1 : 1)), words, links };
}
