"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SITE_LINKS } from "@/components/site/links";


/** Public website menu. A row of links; scrolls sideways on small phones. */
export function SiteNav({ className = "" }: { className?: string }) {
  return <Links pathname={usePathname()} className={className} />;
}

/** Same menu without the current-page highlight (shown while the URL is read). */
export function SiteNavFallback({ className = "" }: { className?: string }) {
  return <Links pathname="" className={className} />;
}

function Links({ pathname, className }: { pathname: string; className: string }) {
  return (
    <nav aria-label="Website" className={`flex gap-1 overflow-x-auto [scrollbar-width:none] ${className}`}>
      {SITE_LINKS.map((l) => {
        const active = l.href === "/" ? pathname === "/" : pathname === l.href || pathname.startsWith(l.href + "/");
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={active ? "page" : undefined}
            className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors ${
              active ? "font-medium text-zinc-950" : "text-zinc-600 hover:text-zinc-950"
            }`}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
