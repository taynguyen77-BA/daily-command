// U1 — UI craft pass (V2.56.1): source-level guards so the pass cannot regress (offline; reads files only).
import fs from "node:fs";
import path from "node:path";
import { ok } from "./harness.mts";

const root = path.resolve(import.meta.dirname, "../../src");
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (p.endsWith(".tsx")) out.push(p);
  }
  return out;
}
const files = walk(root).map((f) => ({ f: path.relative(root, f), s: fs.readFileSync(f, "utf8") }));
const hits = (re: RegExp) => files.filter(({ s }) => re.test(s)).map(({ f }) => f);
const read = (rel: string) => fs.readFileSync(path.resolve(root, "..", rel), "utf8");

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

{
  const g = "U1 Type";
  ok(g, hits(/class(Name)?=[^\n]*\buppercase\b/).length === 0, `no class list uses uppercase (found in: ${hits(/class(Name)?=[^\n]*\buppercase\b/).join(", ") || "none"})`);
  ok(g, hits(/tracking-(wide|wider|widest)\b/).length === 0, "no wide letter spacing on labels");
  ok(g, hits(/text-\[1[01]px\]/).length === 0, "no 10px or 11px text; the smallest size is text-xs (12px)");
  ok(g, hits(/font-(semibold|bold)\b/).length === 0, "weights are 400 and 500 only");
}
{
  const g = "U1 Icons and copy";
  ok(g, hits(/⚠/).length === 0, `no ⚠ glyph in the interface (found in: ${hits(/⚠/).join(", ") || "none"})`);
  const icon = read("src/components/command-center/WarnIcon.tsx");
  ok(g, /<svg/.test(icon) && /strokeWidth="1\.5"/.test(icon) && /currentColor/.test(icon), "WarnIcon is a 1.5-stroke line icon in the text colour");
  const header = read("src/components/command-center/Header.tsx");
  const greetingFiles = header + read("src/app/page.tsx") + read("src/components/command-center/MorningMode.tsx");
  ok(g, !/Good (morning|afternoon|evening)|Here&apos;s what matters/.test(greetingFiles), "no greeting line in the header, Command Center or Morning mode");
  ok(g, !/Data source:|Last synced:|Status:/.test(header), "source badge drops the repeated field names");
  ok(g, !/>\s*CC\s*</.test(header), "no initials tile before the product name");
  const kpi = read("src/components/command-center/KpiStrip.tsx");
  ok(g, !/label: "[A-Z ]{4,}"/.test(kpi), "KPI labels are sentence case");
}
{
  const g = "U1 Color and radius";
  const cfg = read("tailwind.config.ts");
  const strong = /"accent-strong":\s*"(#[0-9a-fA-F]{6})"/.exec(cfg)?.[1] ?? "#000000";
  ok(g, contrast(strong, "#ffffff") >= 4.5, `white text on the solid accent reaches 4.5:1 (is ${contrast(strong, "#ffffff").toFixed(2)})`);
  const css = read("src/app/globals.css");
  ok(g, /\.btn-primary\s*\{\s*@apply[^}]*bg-accent-strong/.test(css), "primary button uses the strong accent");
  ok(g, !files.some(({ s }) => /bg-accent\b(?!-)[^"`\n]*\btext-white\b/.test(s)), "no solid accent fill carries white text");
  ok(g, /borderRadius:\s*\{[^}]*md:\s*"8px"[^}]*lg:\s*"12px"/.test(cfg), "radius scale: controls 8, cards 12");
}
{
  const g = "U1 Spacing and motion";
  const bad = hits(/(?<![\w.\-\[])(?:m|p|mx|my|mt|mb|ml|mr|px|py|pt|pb|pl|pr|gap|gap-x|gap-y|space-x|space-y)-(?:1\.5|2\.5|3\.5)(?![\w.])/);
  ok(g, bad.length === 0, `spacing off the 4px grid is gone (found in: ${bad.join(", ") || "none"})`);
  ok(g, hits(/transition-all/).length === 0, "no transition-all");
  ok(g, /prefers-reduced-motion/.test(read("src/app/globals.css")), "motion is cut for people who ask for less");
}
{
  const g = "U1 Next best action label";
  const nba = read("src/components/command-center/NextBestActions.tsx");
  ok(g, !/#\{card\.rank\}/.test(nba), "the card shows its place in the list, not the rule tier (three Top-score cards all read #6 before)");
  ok(g, /\{i \+ 1\}/.test(nba), "the place is the list index plus one");
  ok(g, !/\{card\.kind\}<\/span>/.test(nba), "the kind is shown with a readable name, not the raw code");
}
