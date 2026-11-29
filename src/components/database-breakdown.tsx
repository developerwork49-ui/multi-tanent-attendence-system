import Link from "next/link";
import { formatBytes } from "@/lib/format";
import type { DatabaseBreakdown } from "@/lib/storage";
import { Stat, StatGrid } from "@/components/ui";

/** The live database size and exactly what it consists of (the parts always add up to the total). */
export function DatabaseBreakdownStats({ b, className = "" }: { b: DatabaseBreakdown; className?: string }) {
  const pct = (n: number) => (b.databaseBytes ? `${((n / b.databaseBytes) * 100).toFixed(1)}% of the database` : "");
  return (
    <StatGrid className={className} cols="grid-cols-2 lg:grid-cols-4">
      <Stat label="Database size (live)" value={formatBytes(b.databaseBytes)} hint={<Link href="/super-admin/database" className="underline underline-offset-4">= schools + platform + system</Link>} />
      <Stat label="Schools" value={formatBytes(b.schools)} hint={`Data, indexes and overhead · ${pct(b.schools)}`} />
      <Stat label="Platform" value={formatBytes(b.platform)} hint={`Logins, sessions, plans, platform logs · ${pct(b.platform)}`} />
      <Stat label="System" value={formatBytes(b.system)} hint={`PostgreSQL catalog and free space · ${pct(b.system)}`} />
    </StatGrid>
  );
}
