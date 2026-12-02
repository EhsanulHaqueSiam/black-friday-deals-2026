// Merges every deal list in sources/ plus data/extra*.json, applies the tags in data/enrich/*.json,
// and writes data/deals.json, docs/data.json (website), data/enrich-queue.json and README.md.
// Run: node scripts/build.ts   (TODAY=YYYY-MM-DD to pin the date)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import {
  TAXONOMY, PLATFORMS, PRICING, ADULT, guessCategory, isCategory, isSubcategory,
  type Category, type Platform, type Pricing,
} from "./taxonomy.ts";
import { SITE, SUGGEST, categoryNav, initPages, renderHome, renderSite, setStats, slug } from "./pages.ts";

const TODAY = new Date(process.env.TODAY ?? new Date().toISOString().slice(0, 10));
const YEAR = 2026;

type Deal = {
  id: string;
  name: string;
  url: string;
  category: Category;
  subcategory?: string;
  platforms: Platform[];
  pricing?: Pricing;
  description?: string; // our own one-liner, from enrichment
  headline: string; // short offer line for the site; data/headlines/*.json, else the deal's first clause
  deal: string;
  codes: string[];
  discount?: number; // biggest "NN% off" in the deal text
  ends?: string; // YYYY-MM-DD, best guess from the deal text
  newCustomersOnly?: boolean;
  upcoming?: boolean; // announced, not live yet
  vendor?: boolean; // submitted by someone who says they work for the company (self-declared)
  sources: string[];
  path: string; // source section path, only used for the fallback category
  about?: string; // source list's description, input for enrichment only (never published)
};
// Tags from data/enrich/*.json (or given inline by a web-research entry).
type Tags = { category: string; subcategory: string; platforms: string[]; pricing: string; description: string };
type Raw = Omit<Deal, "id" | "category" | "platforms" | "headline"> & { tags?: Tags; manual?: boolean; headline?: string; blurb?: string };

// Every 2026 Black Friday deal list on GitHub with parseable deals (found with `gh search repos`).
// Freshest and most code-rich first: on duplicates the earlier one wins ties. Append new lists at
// the end so existing deal ids (and their tags in data/enrich/) stay stable.
const SOURCES = [
  ["trungdq88/Awesome-Black-Friday-Cyber-Monday", "table"],
  ["mRs-/Black-Friday-Deals", "table"],
  ["danmindru/rare-big-deal", "table"],
  ["twf-nikhila/Awesome-Black-Friday-Cyber-Monday-deals", "table"],
  ["Pimjo/black-friday-deals", "table"],
  ["dqhieu/black-friday-deals", "table"],
  ["bergside/awesome-black-friday", "bergside"],
  ["v3nomtech/infosec-cert-black-friday-2026", "table"],
  ["sprfrkr/awesome-black-friday-for-developers", "table"],
  ["Shashankt255/black-friday-deals-2026", "table"],
  ["KevinKaul/black-friday-deals-2026", "table"],
  ["thuongtin/awesome-bfcm-2026", "table"],
  ["labex-labs/black-friday-cyber-monday-deals", "table"],
  ["thoughtcook/verified-black-friday", "table"],
  ["longseespace/mac-black-friday", "table"],
  ["MichaelCyger/Domains-Black-Friday-Cyber-Monday", "table"],
  ["tushargugnani/awesome-black-friday-for-developers", "table"],
  ["thephux/awesome-ios-black-friday", "table"],
  ["carmentune/best-black-friday-saas-deals", "table"],
  ["ps-lo/InfoSec-and-Tech-Black-Friday", "table"],
  ["Somi-AI/black-friday-deals", "table"],
  ["imrishit98/Black-Friday-and-Cyber-Monday-Deals", "table"],
  ["tubeagentkit/awesome-black-friday-ai-deals", "table"],
  ["Themefic-Team/black-friday-deals", "table"],
  ["javabuddy/best-black-friday-cyber-monday-deals-for-developers", "table"],
  ["fansize/awesome-black-friday", "table"],
  ["kacperszurek/blackfriday", "list"],
  ["refinism-B/Awesome-Black-Friday-2026-zh", "table"],
  ["greatfrontend/black-friday-cyber-monday-deals", "table"],
  ["s1ntoneli/Awesome-Black-Friday-Cyber-Monday-for-Mac-Apps", "table"],
  ["Dutchosintguy/osint-black-friday-2026", "table"],
  ["meSingh/awesome-black-friday-dev-deals", "table"],
  ["nick-choudhary/dealsdrop", "table"],
  ["gostudio-ai/curated-black-friday-cyber-monday-deals", "list"],
  ["hehachris/awesome-black-friday-for-vibe-coders", "list"],
  ["OnikurYH/awesome-black-friday-for-creators", "list"],
] as const;

const SKIP_SECTION = /sponsor|featured|table of contents|previous|earlier|archive|watchlist|ending next|other places|how to|add your|submit|submission|about|why|license|legend|what'?s new|no bf deal|free stuff|categories|tips|disclaimer|credits|contribut|special request|affiliate|\b2025\b/i;

// Markdown/HTML -> plain text that stays readable inside our own table.
const clean = (s: string) =>
  s
    .replace(/<br\s*\/?>/gi, " · ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/[💸♾️🔥⭐️]/gu, "")
    .replace(/\s*—\s*/g, ", ")
    .replace(/\s+\.(?=\s|$)/g, ".")
    .replace(/\s*·\s*(·\s*)+/g, " · ")
    .replace(/\s+/g, " ")
    .replace(/^[\s·,]+|[\s·,]+$/g, "")
    .trim();

const NOT_CODES = new Set(["OFF", "FREE", "USD", "EUR", "GBP", "NOW", "NEW", "PRO", "PLUS", "ALL", "AND", "LIVE", "BOGO", "SAVE", "LTD", "ONLY", "YEARLY", "ANNUAL", "MONTHLY", "LIFETIME", "TEAM", "BASIC", "STANDARD", "PREMIUM", "STARTER", "BUSINESS", "INDIVIDUAL", "PERSONAL", "SOLO", "MAX", "ULTRA", "CODE", "COUPON", "NOTE", "UTC", "EST", "PST", "PT", "ET", "API", "AI", "VPN", "SSL", "VPS", "MCP", "CLI", "SDK", "SEO", "UI", "UX", "PDF", "MAC", "IOS", "BFCM", "LAUNCH"]);

// Promo codes: `backticked` or <code> tokens, bold tokens with digits, the token after "code"/"coupon"/"promo", or ?promo= in links.
const extractCodes = (raw: string): string[] => {
  const found = new Set<string>();
  const add = (c: string) => {
    c = c.trim().replace(/[.,;:)]+$/, "");
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,29}$/.test(c)) return;
    if (NOT_CODES.has(c.toUpperCase()) || /^\d+$/.test(c) || /^(19|20)\d\d$/.test(c)) return;
    if (!/[A-Z]/.test(c) && !/\d/.test(c)) return; // plain lowercase words are prose
    if (/^\d+(%|x|k|gb|tb|mo|yr)$/i.test(c)) return;
    found.add(c);
  };
  for (const m of raw.matchAll(/`([^`]+)`/g)) add(m[1]);
  for (const m of raw.matchAll(/<code>([^<]+)<\/code>/gi)) add(m[1]);
  for (const m of raw.matchAll(/(?:code|coupon|promo)[^A-Za-z0-9`*]{0,4}[`*]*([A-Za-z0-9_-]{3,30})/gi))
    if ((/[A-Z0-9]/.test(m[1]) && m[1] === m[1].toUpperCase()) || /\d/.test(m[1])) add(m[1]);
  for (const m of raw.matchAll(/\*\*([A-Z0-9][A-Z0-9_-]{3,29})\*\*/g)) if (/\d/.test(m[1])) add(m[1]);
  for (const m of raw.matchAll(/[?&](?:promo|coupon|discount|code)=([A-Za-z0-9_-]{3,30})/gi)) add(m[1]);
  return [...found];
};

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
// Latest date mentioned in the text; that is almost always the end date.
const extractEnd = (text: string): string | undefined => {
  const dates: Date[] = [];
  const yearOf = (month: number, y?: string) => (y ? Number(y) : month <= 1 ? YEAR + 1 : YEAR);
  for (const m of text.matchAll(/\b(20\d\d)-(\d\d)-(\d\d)\b/g)) dates.push(utc(+m[1], +m[2] - 1, +m[3]));
  for (const m of text.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?!\d)(?:st|nd|rd|th)?(?:,?\s+(20\d\d))?/gi)) {
    const mo = MONTHS.indexOf(m[1].toLowerCase());
    dates.push(utc(yearOf(mo, m[3]), mo, +m[2]));
  }
  for (const m of text.matchAll(/\b(?<!\d)(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:,?\s+(20\d\d))?/gi)) {
    const mo = MONTHS.indexOf(m[2].toLowerCase());
    dates.push(utc(yearOf(mo, m[3]), mo, +m[1]));
  }
  const valid = dates.filter((d) => !Number.isNaN(+d) && d.getUTCFullYear() >= YEAR && d.getUTCFullYear() <= YEAR + 1);
  return valid.length ? new Date(Math.max(...valid.map(Number))).toISOString().slice(0, 10) : undefined;
};

const extractDiscount = (text: string) => {
  const pcts = [...text.matchAll(/(\d{1,3})\s?%\s*(?:off|discount)|(?:save|up to)\s*(\d{1,3})\s?%/gi)]
    .map((m) => Number(m[1] ?? m[2]))
    .filter((n) => n > 0 && n <= 100);
  return pcts.length ? Math.max(...pcts) : undefined;
};

const finish = (name: string, url: string, path: string, rawDeal: string, source: string, about?: string, upcoming?: boolean): Raw | undefined => {
  const deal = clean(rawDeal.replace(/[⏳❌ℹ️✅]/gu, ""));
  if (!name || !deal || deal.length < 3 || !/^https?:\/\//.test(url)) return; // the site puts url in href
  if (/^https?:\/\/(www\.)?(example|product)\.(com|org)\b|\/id0{6,}\b/i.test(url)) return; // template rows in the source lists
  if (/\b2025\b/.test(rawDeal) && !/\b2026\b/.test(rawDeal)) return; // leftover from last year
  // Watchlist rows that only say a sale hasn't started ("no BF", "NO PROMO YET", "Not announced").
  if (/^(not announced|no offer|tbd|tba|n\/a|none)\b|not (announced|live) yet|no offer confirmed|\bno (bf|black friday)\b|no promo yet|\bno sale\b|\[?2026 tba\]?|\bdeal tba\b|no promo (?!code)|no 2026 (promo|deal|sale)/i.test(deal)) return;
  return {
    name, url, path, deal, about: about && clean(about),
    codes: extractCodes(rawDeal + " " + url),
    ends: extractEnd(deal),
    discount: extractDiscount(deal),
    newCustomersOnly: /\bnew (customers?|users?|subscribers?|accounts?|members?)\b/i.test(deal) || undefined,
    upcoming: upcoming || undefined,
    sources: [source],
  };
};

const splitRow = (line: string) =>
  line.trim().replace(/^\||\|$/g, "")
    .split(/\|(?![^\[]*\])(?![^(]*\))/) // pipes outside [link text] and (urls)
    .map((c) => c.trim());

function* sections(md: string) {
  let section = "", sub = "";
  for (const line of md.split("\n")) {
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) {
      const title = clean(h[2]);
      if (h[1].length <= 2) [section, sub] = [title, ""];
      else sub = title;
      continue;
    }
    if (!section || SKIP_SECTION.test(section) || SKIP_SECTION.test(sub)) continue;
    yield { line, path: `${section} > ${sub}` };
  }
}

const LINK = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/;
// Table header words -> column role. Lists name their columns differently; anything else is deal text.
const NAME_COL = /^(product|name|app|apps|tool|service|vendor|platform|provider|company|brand|course|deal)$/;
const DESC_COL = /desc|what it|what to|about|why|focus|overview|summary|說明/;
const SKIP_COL = /^(#|link|links|source|sources|order|status|checked|verified|platforms?|category|categories|get deal|url|website)$/;
const GENERIC_LINK = /^(link|visit|order|get( the)? deal|deal|website|buy|here|source|github|shop|claim|offer details|redeem)\b/i;
const STATUS = /[⏳❌ℹ️✅]/u;

// One table row -> deal, using the header row (when it names its columns) to tell the name,
// description and deal columns apart; otherwise "name link, then description, then deal".
function tableRow(cells: string[], header: string[], path: string, source: string): Raw | undefined {
  const key = header.map((h) => h.toLowerCase().replace(/[^a-z說明 ]/g, "").trim());
  const hasHeader = key.length === cells.length && key.some((h) => DESC_COL.test(h) || /deal|offer|discount|code|price|ends|expires|dates?/.test(h));
  let ni = hasHeader ? key.findIndex((h) => NAME_COL.test(h) && (h !== "deal" || LINK.test(cells[key.indexOf(h)]))) : -1;
  if (ni < 0 || !clean(cells[ni] ?? "")) ni = cells.findIndex((c) => LINK.test(c) && !GENERIC_LINK.test(clean(c.match(LINK)![1])));
  if (ni < 0) return;
  const own = cells[ni].match(LINK);
  let name: string = clean(own ? own[1] : cells[ni].split(/<br\s*\/?>/i)[0]);
  // "Tool, 50% off ..., Black Friday 2026": the offer belongs in the deal, not the name.
  if (name.includes(", ") && (name.length > 40 || /\d+ ?% off|black friday|cyber monday|\$\d/i.test(name))) name = name.split(", ")[0];
  const url = own?.[2] ?? cells.map((c) => c.match(LINK)?.[2]).find((u) => u && !u.includes("github.com"));
  if (!name || !url || NAME_COL.test(name.toLowerCase())) return;

  let about = /<br\s*\/?>/i.test(cells[ni]) ? cells[ni].split(/<br\s*\/?>/i).slice(1).join(" ") : "";
  const parts: string[] = [];
  if (hasHeader) {
    cells.forEach((c, i) => {
      if (i === ni || !/[\p{L}\p{N}]/u.test(clean(c))) return; // empty, dash or emoji-only cells
      if (DESC_COL.test(key[i])) about ||= c;
      else if (SKIP_COL.test(key[i])) parts.push(c.match(STATUS)?.[0] ?? "");
      // short cells such as "$5.00" read better with their column name
      else parts.push(clean(c).length < 25 && key[i] && !/deal|offer|discount|promo/.test(key[i]) ? `${clean(header[i])}: ${c}` : c);
    });
  } else {
    const rest = cells.slice(ni + 1);
    if (!about && rest.length > 1) about = rest.shift()!;
    parts.push(...rest);
  }
  const rawDeal = parts.filter(Boolean).join(" · ");
  const status = rawDeal.match(STATUS)?.[0];
  if (status === "❌" || status === "ℹ️") return;
  const d = finish(name, url, path, rawDeal, source, about, status === "⏳");
  // An "Ends"/"Expires" column is the end date; other dates in the row are often "checked on" notes.
  const endCol = hasHeader ? key.findIndex((h) => /^(ends?|expires?|end date|valid until|until|validity)$/.test(h)) : -1;
  if (d && endCol >= 0) d.ends = extractEnd(clean(cells[endCol]));
  return d;
}

// <table> blocks -> pipe tables, so parseTable reads HTML tables too. Anchors become [text](href);
// an image-only anchor keeps its alt text (some lists put the promo code in a badge's alt).
const htmlTables = (md: string) =>
  md.replace(/<table[\s\S]*?<\/table>/gi, (table) =>
    [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map(([tr]) => {
      const cells = [...tr.matchAll(/<t([hd])\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)];
      const row = "| " + cells.map(([, , c]) => c
        .replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, inner: string) =>
          `[${inner.replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "$1").replace(/<(?!br)[^>]+>/gi, "").trim()}](${href})`)
        .replace(/<code>([^<]*)<\/code>/gi, "`$1`")
        .replace(/<img[^>]*>/gi, "")
        .replace(/^(\s*<br\s*\/?>)+/i, "")
        .replace(/\s+/g, " ")
        .replace(/\|/g, "/")
        .trim()).join(" | ") + " |";
      return cells[0]?.[1] === "h" ? `${row}\n|${" --- |".repeat(cells.length)}` : row;
    }).join("\n"));

function parseTable(md: string, source: string): Raw[] {
  const out: Raw[] = [];
  let prev: string[] = [];
  let header: string[] = [];
  for (const { line, path } of sections(htmlTables(md))) {
    const t = line.trim();
    if (!t.startsWith("|")) {
      if (t) [prev, header] = [[], []]; // a table ended
      continue;
    }
    if (/^\|\s*:?-{2,}/.test(t)) {
      header = prev.map(clean);
      continue;
    }
    const cells = splitRow(line);
    prev = cells;
    // Card grids: several "[Name](url)<br>offer" cells in one row, one deal each.
    const cards = cells.filter((c) => /^\**\[[^\]]+\]\(https?:[^)]+\)\**[^<]{0,40}<br/i.test(c));
    if (cards.length >= 2) {
      for (const c of cards) {
        const [, n, u] = c.match(LINK)!;
        const d = finish(clean(n), u, path, c.split(/<br\s*\/?>/i).slice(1).join(" · "), source);
        if (d) out.push(d);
      }
      continue;
    }
    const d = tableRow(cells, header, path, source);
    if (!d) continue;
    // Same product on consecutive rows (domain lists have one row per TLD): one deal with every line.
    const last = out.at(-1);
    if (last && last.name === d.name && last.sources[0] === source) {
      last.deal += ` / ${d.deal}`;
      last.codes = [...new Set([...last.codes, ...d.codes])];
      last.ends = [last.ends, d.ends].filter(Boolean).sort().pop();
      last.discount = Math.max(last.discount ?? 0, d.discount ?? 0) || undefined;
    } else out.push(d);
  }
  return out;
}

// Bullet lists, "- [Name](url) - text" or "- **[Name](url)**: text". The offer is the text itself,
// the text before a <br> (description after it), or indented lines under the item (description on the item line).
function parseList(md: string, source: string): Raw[] {
  const out: Raw[] = [];
  let cur: { name: string; url: string; text: string; path: string; body: string[] } | undefined;
  const flush = () => {
    if (!cur) return;
    const [head, ...tail] = cur.text.split(/<br\s*\/?>/i);
    const below = [...tail, ...cur.body].join(" · ");
    const d = cur.body.length ? finish(cur.name, cur.url, cur.path, below, source, head) : finish(cur.name, cur.url, cur.path, head, source, tail.join(" "));
    if (d) out.push(d);
    cur = undefined;
  };
  for (const { line, path } of sections(md)) {
    const m = line.match(/^\s*[-*] .*?\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\**\s*[-–:]\s*(.*)/);
    if (m) {
      flush();
      cur = { name: clean(m[1]), url: m[2], text: m[3], path, body: [] };
    } else if (cur && path === cur.path && /^\s+\S/.test(line)) cur.body.push(line.trim().replace(/^>\s*/, ""));
    else if (line.trim()) flush();
  }
  flush();
  return out;
}

// bergside: "- **[Name](affiliate)** - description" followed by a <details> block with the terms.
function parseBergside(md: string, source: string): Raw[] {
  const out: Raw[] = [];
  let cur: { name: string; url: string; about: string; path: string; body: string[] } | undefined;
  const flush = () => {
    if (!cur) return;
    const text = cur.body.join(" ");
    const offer = text.match(/\[Offer details\]\((https?:\/\/[^)\s]+)\)/)?.[1];
    const d = finish(cur.name, offer ?? cur.url, cur.path, text.replace(/\[(Offer details|Promotion terms)\]\([^)]*\)/g, ""), source, cur.about);
    if (d) out.push(d);
    cur = undefined;
  };
  for (const { line, path } of sections(md)) {
    const item = line.match(/^- .*?\*\*\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\*\*\s*-\s*(.*)/);
    if (item) {
      flush();
      cur = { name: clean(item[1]), url: item[2], about: item[3], path, body: [] };
    } else if (cur && line.trim()) cur.body.push(line.replace(/<\/?(details|summary)>/g, " ").trim());
  }
  flush();
  return out;
}

// --- load -------------------------------------------------------------------
const fileFor = (repo: string) => `sources/${repo.replace("/", "_")}.md`;
// --fetch refreshes sources/ with each list's current README (needs the gh CLI, logged in).
// Lists whose README is only an index: the deals are in the .md pages it links, fetched and appended.
const PAGED = new Set<string>(["thuongtin/awesome-bfcm-2026"]);
if (process.argv.includes("--fetch"))
  for (const [repo] of SOURCES) {
    const get = (path: string) =>
      Buffer.from(execFileSync("gh", ["api", `repos/${repo}/${path}`, "--jq", ".content"], { encoding: "utf8" }), "base64").toString("utf8");
    const readme = get("readme");
    const pages = PAGED.has(repo) ? [...new Set([...readme.matchAll(/\]\(\.?\/?([\w-]+\.md)\)/g)].map((m) => m[1]))] : [];
    writeFileSync(fileFor(repo), [readme, ...pages.map((p) => get(`contents/${p}`))].join("\n\n"));
  }
const raws: Raw[] = [];
const perSource: Record<string, number> = {};
for (const [repo, kind] of SOURCES) {
  if (!existsSync(fileFor(repo))) throw new Error(`missing ${fileFor(repo)}: run with --fetch`);
  const md = readFileSync(fileFor(repo), "utf8");
  const rows = kind === "bergside" ? parseBergside(md, repo) : kind === "list" ? parseList(md, repo) : parseTable(md, repo);
  perSource[repo] = rows.length;
  raws.push(...rows);
}

// Deals found by web research. Shape: { name, url, category, deal, codes, ends?, upcoming?, source }.
type Extra = { name: string; url: string; category: string; deal: string; codes?: string[]; ends?: string; upcoming?: boolean; source: string }
  & Partial<Pick<Tags, "subcategory" | "platforms" | "pricing" | "description">> & { headline?: string; vendor?: boolean };
// data/extra.json is checked by hand, so it loads first and wins ties against agent research.
const extraFiles = readdirSync("data").filter((f) => /^extra.*\.json$/.test(f)).sort((a, b) => +(b === "extra.json") - +(a === "extra.json"));
for (const f of extraFiles) {
  for (const e of JSON.parse(readFileSync(`data/${f}`, "utf8")) as Extra[]) {
    const d = finish(e.name, e.url, e.category, e.deal, e.source, undefined, e.upcoming);
    const tags = e.subcategory ? { category: e.category, subcategory: e.subcategory, platforms: e.platforms ?? [], pricing: e.pricing ?? "", description: e.description ?? "" } : undefined;
    if (d) raws.push({ ...d, codes: e.codes?.length ? e.codes : d.codes, ends: e.ends ?? d.ends, tags, headline: e.headline, vendor: e.vendor || undefined, blurb: e.description,
      // hand-checked entries and maintainer-approved submissions win merges
      manual: f === "extra.json" || f === "extra-community.json" || undefined });
  }
}

// --- merge duplicates ---------------------------------------------------------
// Name without taglines: "Quotion - Apple Notes to blogs" -> "quotion"
const nameKey = (n: string) =>
  n.split(/\s[-–—:|]\s|\s\(|:\s/)[0].toLowerCase().replace(/\.(com|app|io|ai|dev|co|so)$/, "").replace(/[^a-z0-9]/g, "");
const urlKey = (u: string) => {
  try {
    const x = new URL(u);
    return (x.hostname.replace(/^www\./, "") + x.pathname.replace(/\/+$/, "")).toLowerCase();
  } catch {
    return u;
  }
};
// Web-researched deals (source is a URL) were checked against the vendor's 2026 page, so they win.
const score = (d: Raw) =>
  (d.manual ? 32 : 0) + (d.sources.some((s) => s.startsWith("http")) ? 8 : 0) + (d.codes.length ? 4 : 0) + (d.ends ? 2 : 0) + (d.upcoming ? 0 : 1);

const byKey = new Map<string, Raw>();
const merged: Raw[] = [];
for (const d of raws) {
  const keys = [nameKey(d.name) && `n:${nameKey(d.name)}`, `u:${urlKey(d.url)}`].filter(Boolean);
  const hit = keys.map((k) => byKey.get(k)).find(Boolean);
  if (!hit) {
    merged.push(d);
    keys.forEach((k) => byKey.set(k, d));
    continue;
  }
  const sources = [...new Set([...hit.sources, ...d.sources])];
  const about = hit.about ?? d.about;
  if (score(d) > score(hit)) Object.assign(hit, d, { name: hit.name }); // first name keeps the id (and its tags) stable
  Object.assign(hit, { sources, about });
  keys.forEach((k) => byKey.set(k, hit));
}

// --- ids + enrichment -------------------------------------------------------------
const tags: Record<string, Tags> = {};
if (existsSync("data/enrich"))
  for (const f of readdirSync("data/enrich").filter((f) => f.endsWith(".json")))
    Object.assign(tags, JSON.parse(readFileSync(`data/enrich/${f}`, "utf8")));

// Short offer lines written per deal id; until one exists, the deal text's first clause.
const headlines: Record<string, string> = {};
if (existsSync("data/headlines"))
  for (const f of readdirSync("data/headlines").filter((f) => f.endsWith(".json")))
    Object.assign(headlines, JSON.parse(readFileSync(`data/headlines/${f}`, "utf8")));
const autoHeadline = (deal: string) => {
  const first = deal.split(/ · |; |\. (?=[A-Z])/)[0];
  return first.length > 90 ? first.slice(0, 88).replace(/\s+\S*$/, "") + "…" : first;
};

const seen = new Set<string>();
const bad: string[] = [];
const deals: Deal[] = merged.map((r) => {
  let id = nameKey(r.name) || urlKey(r.url).replace(/[^a-z0-9]/g, "");
  for (let n = 2; seen.has(id); n++) id = `${nameKey(r.name)}-${n}`;
  seen.add(id);
  const t = tags[id] ?? r.tags;
  if (t && !(isCategory(t.category) && isSubcategory(t.category, t.subcategory))) bad.push(`${id}: ${t.category} > ${t.subcategory}`);
  const ok = t && isCategory(t.category) && isSubcategory(t.category, t.subcategory);
  return {
    ...r,
    id,
    // extras pass their category as path, so a submission without a subcategory keeps it
    category: ok ? (t.category as Category) : isCategory(r.path) ? r.path : guessCategory(r.path),
    subcategory: ok ? t.subcategory : undefined,
    platforms: (t?.platforms ?? []).filter((p): p is Platform => (PLATFORMS as readonly string[]).includes(p)),
    pricing: PRICING.find((p) => p === t?.pricing),
    description: t?.description ?? r.blurb,
    // A research entry carries its own headline for its own (winning) deal text; it beats older stored ones.
    headline: r.headline ?? headlines[id] ?? autoHeadline(r.deal),
    // The headline names the main offer; the deal text's biggest % can be an unrelated "up to".
    discount: ((r.headline ?? headlines[id]) && extractDiscount(r.headline ?? headlines[id]!)) || r.discount,
  };
});
if (bad.length) console.warn(`ignored ${bad.length} tags outside the taxonomy:\n  ${bad.slice(0, 20).join("\n  ")}`);

const expired = deals.filter((d) => d.ends && new Date(d.ends) < TODAY);
// Enrichment agents mark listings with no actual offer ("No offer confirmed yet") this way.
const notDeals = deals.filter(
  (d) => d.description?.startsWith("NOT A DEAL") || /^(tba|free|free to use|free, self-hosted)$|no storewide (sale|discount)/i.test(d.headline),
);
// Entries rejected by hand (low trust, wrong product): data/blocklist.json is a list of names.
// Deals whose page is gone or whose domain no longer resolves (scripts/check-links.ts).
const deadIds = new Set(Object.keys(existsSync("data/deadlinks.json") ? JSON.parse(readFileSync("data/deadlinks.json", "utf8")) : {}));
const blocked = new Set(existsSync("data/blocklist.json") ? (JSON.parse(readFileSync("data/blocklist.json", "utf8")) as string[]).map((n) => n.toLowerCase()) : []);
const live = deals
  .filter((d) => !expired.includes(d) && !notDeals.includes(d) && !blocked.has(d.name.toLowerCase()) && !deadIds.has(d.id))
  .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));

// --- write data ----------------------------------------------------------------------
const publish = ({ path, about, tags: _, manual: __, blurb: ___, ...d }: Deal & { tags?: Tags; manual?: boolean; blurb?: string }) => d; // drops build-only fields
mkdirSync("docs", { recursive: true });
writeFileSync("data/deals.json", JSON.stringify(live.map(publish), null, 2) + "\n");
const stats = { live: live.length, withCodes: live.filter((d) => d.codes.length).length, sources: SOURCES.length, sourceRepos: SOURCES.map(([r]) => r), builtAt: TODAY.toISOString().slice(0, 10) };
// Editors' picks: [{ id, why }] chosen by hand; ids that are no longer live drop out.
const picks = existsSync("data/picks.json")
  ? (JSON.parse(readFileSync("data/picks.json", "utf8")) as { id: string; why: string }[]).filter((p) => live.some((d) => d.id === p.id))
  : [];
// Best brands: household names (data/brands.json, ids), shown as a logo grid; gone ones drop out.
const brands = existsSync("data/brands.json") ? (JSON.parse(readFileSync("data/brands.json", "utf8")) as string[]).filter((id) => live.some((d) => d.id === id)) : [];
writeFileSync("docs/data.json", JSON.stringify({ ...stats, taxonomy: TAXONOMY, picks, brands, deals: live.map(publish) }));
writeFileSync(
  "data/enrich-queue.json",
  JSON.stringify(live.filter((d) => !d.subcategory).map((d) => ({ id: d.id, name: d.name, url: d.url, section: d.path, about: d.about, deal: d.deal.slice(0, 240) })), null, 1) + "\n",
);

// --- static directory pages ---------------------------------------------------------

// Cache-busting: Pages lets browsers cache for 10 minutes, so assets carry a content hash.
const hash = (f: string) => createHash("sha1").update(readFileSync(f)).digest("hex").slice(0, 8);
const v = { app: hash("docs/app.js"), css: hash("docs/style.css"), page: hash("docs/page.js"), fx: hash("docs/fx.js") };
// Best brands: household names (data/brands.json, ids); gone ones drop out.
const brandIds = existsSync("data/brands.json") ? (JSON.parse(readFileSync("data/brands.json", "utf8")) as string[]).filter((id) => live.some((d) => d.id === id)) : [];
// Rank static pages by live engagement too (likes, shares, clicks); skipped when offline.
try {
  const r = await fetch(`${SITE}api/stats`, { signal: AbortSignal.timeout(8000) });
  if (r.ok) setStats(await r.json());
} catch {}
initPages(stats.builtAt, [...picks.map((p) => p.id), ...brandIds]);
const home = renderHome(live.map(publish), picks, stats.builtAt);
const index = readFileSync("docs/index.html", "utf8")
  .replace(/<!--cats-->[\s\S]*?<!--\/cats-->/, `<!--cats-->${categoryNav(live)}<!--/cats-->`)
  .replace(/src="app\.js(\?v=\w+)?"/, `src="app.js?v=${v.app}"`)
  .replace(/src="fx\.js(\?v=\w+)?"/, `src="fx.js?v=${v.fx}"`)
  .replace(/href="style\.css(\?v=\w+)?"/, `href="style.css?v=${v.css}"`)
  // crawlable home: JSON-LD, the most popular deals as static rows, and the FAQ
  .replace(/<!--ld-->[\s\S]*?<!--\/ld-->/, `<!--ld-->${home.ld}<!--/ld-->`)
  .replace(/<!--ssr-->[\s\S]*?<!--\/ssr-->/, `<!--ssr-->${home.ssr}<!--/ssr-->`)
  .replace(/<!--faq-->[\s\S]*?<!--\/faq-->/, `<!--faq-->${home.faqHtml}<!--/faq-->`);
writeFileSync("docs/index.html", index);
const pageCount = renderSite(live.map(publish), stats.builtAt, v, SOURCES.length);

// --- README (index) + directory/<category>.md -------------------------------------------
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const shortDate = (d?: string) => (d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "");
const page = (d: Deal) => `${SITE}deal/${d.id}/`;
const favicon = (u: string) => {
  try {
    return `<img src="https://www.google.com/s2/favicons?domain=${new URL(u).hostname}&sz=32" width="16" height="16" alt=""> `;
  } catch {
    return "";
  }
};
const row = (d: Deal) =>
  `| ${d.category === ADULT ? "" : favicon(d.url)}[${cell(d.name)}](${d.url}) | ${cell(d.description ?? "")} | ${d.upcoming ? "**Soon.** " : ""}${cell(d.headline)} | ${d.codes.map((c) => `\`${c}\``).join(" ")} | ${shortDate(d.ends)} | [details](${d.category === ADULT ? d.url : page(d)}) |`;
const HEAD = "| Product | What it is | Offer | Code | Ends | |\n|---|---|---|---|---|---|";
const byDiscount = (a: Deal, b: Deal) => (b.discount ?? -1) - (a.discount ?? -1) || a.name.localeCompare(b.name);

const cats = (Object.keys(TAXONOMY) as Category[])
  .map((c) => {
    const ds = live.filter((d) => d.category === c);
    const subs = [...TAXONOMY[c], undefined]
      .map((s) => [s ?? "More", ds.filter((d) => d.subcategory === s).sort(byDiscount)] as const)
      .filter(([, x]) => x.length);
    return { c, ds, subs, file: `directory/${slug(c)}.md` };
  })
  .filter((x) => x.ds.length);

rmSync("directory", { recursive: true, force: true });
mkdirSync("directory", { recursive: true });
for (const { c, ds, subs, file } of cats) {
  const body = subs.map(([s, x]) => `## ${s}\n\n${HEAD}\n${x.map(row).join("\n")}\n`).join("\n");
  writeFileSync(
    file,
    `# ${c} Black Friday & Cyber Monday 2026 deals\n\n[All categories](../README.md) · [Browse on the website](${SITE}c/${slug(c)}/) · [Suggest a deal](${SUGGEST})\n\n**${ds.length} live deals**, ${ds.filter((d) => d.codes.length).length} with promo codes. Biggest discounts first. Last built ${stats.builtAt}.\n\n${subs.map(([s, x]) => `- [${s}](#${s.toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-")}) (${x.length})`).join("\n")}\n\n${c === ADULT ? `<details><summary>18+ only. Click to show.</summary>\n\n${body}\n</details>\n` : body}`,
  );
}

const soon = new Date(+TODAY + 3 * 864e5);
const endingSoon = live.filter((d) => d.ends && new Date(d.ends) <= soon && d.category !== ADULT).sort((a, b) => a.ends!.localeCompare(b.ends!));
const pickRows = picks.map((p) => live.find((d) => d.id === p.id)!).filter(Boolean);

// README banner, redrawn every build so its numbers stay current. SVG so the build needs no image deps;
// GitHub renders it without web fonts, hence the system font stack.
const fmt = (n: number) => n.toLocaleString("en-US");
const SANS = "-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
mkdirSync("assets", { recursive: true });
writeFileSync(
  "assets/banner.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400" viewBox="0 0 1200 400">
<rect width="1200" height="400" fill="#000"/><rect width="1200" height="6" fill="#ff6a2b"/>
<text x="64" y="86" font-family="${SANS}" font-size="30" font-weight="700" fill="#fff">BF<tspan fill="#ff6a2b">26</tspan> deals</text>
<text x="64" y="186" font-family="${SANS}" font-size="60" font-weight="800" fill="#fff">Black Friday &amp; Cyber Monday 2026</text>
<text x="64" y="256" font-family="${SANS}" font-size="60" font-weight="800" fill="#fff">deals, all in one place</text>
<text x="64" y="330" font-family="${SANS}" font-size="28" fill="#9a9a9a"><tspan fill="#ff6a2b" font-weight="700">${fmt(stats.live)}</tspan> live deals  ·  <tspan fill="#fff" font-weight="700">${fmt(stats.withCodes)}</tspan> promo codes  ·  <tspan fill="#fff" font-weight="700">${SOURCES.length}</tspan> GitHub lists merged</text>
</svg>
`,
);
const badge = (label: string, value: string | number, color = "ff6a2b") =>
  `<img alt="${label}: ${value}" src="https://img.shields.io/badge/${encodeURIComponent(label.replace(/-/g, "--"))}-${encodeURIComponent(String(value).replace(/-/g, "--"))}-${color}?style=flat-square&labelColor=111">`;
const ICON: Record<Category, string> = {
  "AI Tools": "🤖", "Developer Tools": "🛠️", "Design": "🎨", "Photo, Video & Audio": "🎬", "Productivity": "✅",
  "Mac & Desktop Utilities": "💻", "Security & Privacy": "🔒", "Hosting & Cloud": "☁️", "Websites & E-commerce": "🛒",
  "Marketing & Sales": "📈", "Business & Finance": "💼", "Learning": "🎓", "Entertainment": "🍿", "Gaming": "🎮",
  "Hardware & Electronics": "🔌", "Health & Lifestyle": "🌿", "Bundles & Deal Sites": "📦", "Adult (18+)": "🔞",
};

const readme = `<p align="center"><a href="${SITE}"><img src="assets/banner.svg" alt="BF26 deals: ${fmt(stats.live)} live Black Friday and Cyber Monday 2026 deals" width="100%"></a></p>

<p align="center">
${badge("live deals", fmt(stats.live))}
${badge("promo codes", fmt(stats.withCodes), "fff")}
${badge("lists merged", SOURCES.length, "fff")}
${badge("updated", stats.builtAt, "fff")}
</p>

<h3 align="center"><a href="${SITE}">Open the website</a> · <a href="#browse-by-category">Browse by category</a> · <a href="${SITE}submit/">List your deal</a> · <a href="${SITE}data.json">JSON data</a></h3>

# Black Friday & Cyber Monday 2026 Deals Directory

**${stats.live} live deals**, **${stats.withCodes} with promo codes**, from ${SOURCES.length} community deal lists on GitHub plus web, X and Reddit research. Duplicates, expired offers and "coming soon" placeholders are removed, and every deal is tagged by category, platform and pricing.

<table><tr>
<td width="68%"><a href="${SITE}"><img src="assets/site-desktop.png" alt="The BF26 deals website on desktop"></a></td>
<td width="32%"><a href="${SITE}"><img src="assets/site-mobile.png" alt="The BF26 deals website on a phone"></a></td>
</tr></table>

## 👉 [Open the website: ${SITE.replace("https://", "").replace(/\/$/, "")}](${SITE})

Search by product or company (typos are forgiven), filter by category, platform or "ending in 24 / 48 hours", copy codes in one tap, and share any deal: shared links open the deal's page on the site, and "Get deal" takes you to the vendor.

**How "Popular" works:** deals are ranked by what people actually do on the site: likes (▲), shares, "Get deal" clicks, opens from search and page views, plus how many independent deal lists carry the deal. Counts update live.

Black Friday is **Nov 27, 2026**, Cyber Monday is **Nov 30, 2026**. Last built **${stats.builtAt}**.

## For companies: list your deal for free

[List your product](${SITE}submit/): fill a short form, a bot checks it within a minute, and once approved your deal gets its own page with a followed link to your site, a spot in its category, search and the sitemap, an optional "Listed by the company" tag and a "Listed on" badge. Details in [CONTRIBUTING.md](CONTRIBUTING.md).

## For AI agents and tools

- [llms.txt](${SITE}llms.txt): summary, best deal per category, editors' picks
- [llms-full.txt](${SITE}llms-full.txt): every live deal, one line each
- [data.json](${SITE}data.json): all deals as JSON (name, url, category, headline, codes, ends, discount)
- [sitemap.xml](${SITE}sitemap.xml)

## Browse by category

| Category | Deals | Subcategories |
|---|---|---|
${cats.map(({ c, ds, subs, file }) => `| ${ICON[c]} [${c}](${file}) | ${ds.length} | ${subs.map(([s, x]) => `${s} ${x.length}`).join(", ")} |`).join("\n")}

## Editors' picks

${HEAD}
${pickRows.map(row).join("\n")}

## Ending in the next 3 days

${endingSoon.length} deals end by ${shortDate(soon.toISOString())}. The ${Math.min(40, endingSoon.length)} biggest discounts are below; [see all of them on the website](${SITE}).

${HEAD}
${[...endingSoon].sort(byDiscount).slice(0, 40).sort((a, b) => a.ends!.localeCompare(b.ends!) || byDiscount(a, b)).map(row).join("\n")}

## Sources

Merged from these lists. Thank you to their maintainers and contributors.

${SOURCES.map(([s]) => `- [${s}](https://github.com/${s})`).join("\n")}
- Web, X and Reddit research: vendor pages, dated 2026 roundups and posts by the vendors themselves, linked on each deal's page.

${raws.length} rows parsed, ${merged.length} unique deals after merging, ${expired.length} expired and ${notDeals.length} unconfirmed listings removed. Descriptions and headlines are written for this list.

## Rebuild

\`\`\`sh
node scripts/build.ts --fetch  # pull every list's latest README (needs gh), then rebuild
node scripts/build.ts          # rebuild data, README, directory/ and the website in docs/ (Node 23.6+)
\`\`\`

All data is in [data/deals.json](data/deals.json).
`;
writeFileSync("README.md", readme);
console.table(perSource);
console.log({ parsed: raws.length, unique: merged.length, expired: expired.length, ...stats, sourceRepos: undefined, tagged: live.filter((d) => d.subcategory).length, queue: live.filter((d) => !d.subcategory).length, pages: pageCount });
