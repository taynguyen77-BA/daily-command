"use client";

import Link from "next/link";
import type { Kpis } from "@/lib/command-center/selectors";

// A figure is read first, so it keeps the text colour; the severity lives in the small dot.
const TILES: { key: keyof Kpis; label: string; href: string; dot: string }[] = [
  { key: "needAttention", label: "Need attention", href: "/priorities?filter=CRITICAL", dot: "bg-red" },
  { key: "watching", label: "Watching", href: "/priorities?filter=HIGH", dot: "bg-orange" },
  { key: "onTrack", label: "On track", href: "/priorities?filter=ON_TRACK", dot: "bg-green" },
  { key: "overdue", label: "Overdue", href: "/priorities?filter=OVERDUE", dot: "bg-yellow" },
];

export function KpiStrip({ kpis }: { kpis: Kpis }) {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
      {TILES.map((tile) => (
        <Link
          key={tile.key}
          href={tile.href}
          className="rounded-lg border border-border bg-surface p-4 transition-colors hover:bg-surface2"
        >
          <p className="flex items-center gap-2 text-xs font-medium text-text3">
            <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${tile.dot}`} />
            {tile.label}
          </p>
          <p className="tabular mt-2 font-display text-3xl font-medium text-text">{kpis[tile.key]}</p>
        </Link>
      ))}
    </div>
  );
}
