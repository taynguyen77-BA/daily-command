// U2 — enum values read as words, fewer chips on an attention card, sentence-case section titles (V2.56.3; offline).
import fs from "node:fs";
import path from "node:path";
import { ok } from "./harness.mts";
import { humanizeLabel } from "../../src/lib/command-center/humanize-label";

const read = (rel: string) => fs.readFileSync(path.resolve(import.meta.dirname, "../..", rel), "utf8");

{
  const g = "U2 humanizeLabel";
  ok(g, humanizeLabel("HIGH") === "High", "HIGH -> High");
  ok(g, humanizeLabel("PARTIALLY_EFFECTIVE") === "Partially effective", "underscores become spaces, only the first letter is capital");
  ok(g, humanizeLabel("RE_ESCALATED") === "Re-escalated", "RE_ prefix keeps its hyphen");
  ok(g, humanizeLabel("NO_CHANGE") === "No change", "NO_CHANGE -> No change");
  ok(g, humanizeLabel("") === "" && humanizeLabel("  ") === "", "empty stays empty");
  ok(g, humanizeLabel("Already fine") === "Already fine", "mixed case input is left alone");
}
{
  const g = "U2 Badges";
  const ui = read("src/components/command-center/ui.tsx");
  ok(g, !/>\{(level|severity|heat|lifecycle)\}</.test(ui), "no badge prints the raw enum value");
  ok(g, !/\.replace\(\/_\/g, " "\)/.test(ui), "badges no longer use a bare underscore replace (value stayed in capitals)");
  ok(g, (ui.match(/humanizeLabel\(/g) ?? []).length >= 8, "the shared badges call humanizeLabel");
}
{
  const g = "U2 Attention card chips";
  const panel = read("src/components/command-center/AttentionQueuePanel.tsx");
  ok(g, /lifecycle !== "ACTIVE" &&/.test(panel), "the default lifecycle (Active) is not shown as a chip");
  ok(g, !/<MetaPill variant="accent">Decision needed<\/MetaPill>/.test(panel), "Decision needed is quiet text, not a second coloured chip");
  const ui = read("src/components/command-center/ui.tsx");
  ok(g, !/function CategoryBadge[\s\S]{0,260}border border-border bg-surface2/.test(ui), "the category is plain muted text, not a bordered chip");
}
{
  const g = "U2 Section titles";
  // Names of areas that are also in the navigation keep their capitals (a test locks the nav labels).
  const areas = new Set(["My Work", "Command Center", "Attention Queue", "Weekly Review", "Meeting Mode", "Delivery Loops", "Decision Log", "Project Memory", "Action Plan", "Sprint Readiness", "Data & Settings", "Daily Command"]);
  const proper = new Set(["Jira", "Slack", "Claude", "AI", "Anthropic", "API", "KV", "JSON"]);
  const offenders: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith(".tsx")) {
        for (const m of fs.readFileSync(p, "utf8").matchAll(/\btitle="([A-Z][^"]*)"/g)) {
          const t = m[1];
          if (/[—.:+]/.test(t) || t.split(" ").length > 6 || areas.has(t)) continue;
          const words = t.split(" ").slice(1).filter((w) => /^[A-Z][a-z]+$/.test(w) && !proper.has(w));
          if (words.length > 0) offenders.push(`${path.basename(p)}: ${t}`);
        }
      }
    }
  };
  walk(path.resolve(import.meta.dirname, "../../src"));
  ok(g, offenders.length === 0, `section titles are sentence case (still capitalised: ${offenders.slice(0, 6).join(" | ") || "none"})`);
}
{
  const g = "U2 Keycaps and trust dimensions";
  const css = read("src/app/globals.css");
  ok(g, /kbd\s*\{[^}]*font-mono[^}]*\}/.test(css) || /kbd\s*\{\s*@apply[^}]*font-mono/.test(css), "keyboard shortcuts are drawn as keycaps (kbd has a style)");
  const ds = read("src/app/data-settings/page.tsx");
  ok(g, !/\$\{TRUST_STATUS_STYLE\[entry\.status\]\}`\}>\{entry\.category\}/.test(ds), "a trust dimension's name keeps the text colour (colour only on its status dot)");
  ok(g, /TRUST_STATUS_DOT\[entry\.status\]/.test(ds), "the status is a dot");
  ok(g, /sr-only[^<]*\{entry\.status\}/.test(ds), "the status is also in text for screen readers");
}
{
  const g = "U2 Table cell padding";
  const css = read("src/app/globals.css");
  ok(g, /th,\s*td\s*\{[^}]*padding-inline:\s*0/.test(css), "table cells reset the browser's 1px side padding so headers and values start on one line");
}
