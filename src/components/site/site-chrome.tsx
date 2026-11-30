import Link from "next/link";
import { Suspense } from "react";
import { getCurrentUser, homePathFor } from "@/lib/auth/dal";
import { getPlatformSettings } from "@/lib/settings";
import { LogoMark } from "@/components/icons";
import { ButtonLink } from "@/components/ui";
import { SITE_LINKS } from "@/components/site/links";
import { SiteNav, SiteNavFallback } from "@/components/site/site-nav";

/** Shared width for every section of the public website. */
export const container = "mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-zinc-200 bg-white">
      <div className={`${container} flex h-16 items-center gap-6`}>
        <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="Home">
          <LogoMark size={28} />
          <Suspense fallback={<span className="text-[15px] font-semibold text-zinc-950">Attendance</span>}>
            <PlatformName />
          </Suspense>
        </Link>
        <Suspense fallback={<SiteNavFallback className="hidden flex-1 md:flex" />}>
          <SiteNav className="hidden flex-1 md:flex" />
        </Suspense>
        <div className="ml-auto flex items-center gap-2">
          <Suspense fallback={<SignInLink />}>
            <AccountLink />
          </Suspense>
          <ButtonLink href="/pricing" className="hidden sm:inline-flex">
            Get started
          </ButtonLink>
        </div>
      </div>
      <Suspense fallback={<SiteNavFallback className="border-t border-zinc-100 px-2 py-1.5 md:hidden" />}>
        <SiteNav className="border-t border-zinc-100 px-2 py-1.5 md:hidden" />
      </Suspense>
    </header>
  );
}

async function PlatformName() {
  const { platformName } = await getPlatformSettings();
  return <span className="text-[15px] font-semibold text-zinc-950">{platformName}</span>;
}

function SignInLink() {
  return (
    <ButtonLink href="/login" variant="ghost">
      Log in
    </ButtonLink>
  );
}

/** "Log in", or "Dashboard" for someone who is already signed in. */
async function AccountLink() {
  const user = await getCurrentUser();
  if (!user) return <SignInLink />;
  return (
    <ButtonLink href={homePathFor(user.role)} variant="ghost">
      Dashboard
    </ButtonLink>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-zinc-200 bg-zinc-50">
      <Suspense fallback={<div className="h-56" />}>
        <FooterContent />
      </Suspense>
    </footer>
  );
}

async function FooterContent() {
  const settings = await getPlatformSettings();
  const year = new Date().getFullYear();
  const col = "space-y-2.5 text-sm";
  const link = "text-zinc-600 transition-colors hover:text-zinc-950";
  return (
    <div className={`${container} py-12`}>
      <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-3">
          <div className="flex items-center gap-2.5">
            <LogoMark size={24} />
            <span className="text-sm font-semibold text-zinc-950">{settings.platformName}</span>
          </div>
          <p className="max-w-xs text-sm text-zinc-500">School management and attendance software for schools of every size.</p>
        </div>
        <div>
          <h2 className="mb-3 text-sm font-medium text-zinc-950">Product</h2>
          <ul className={col}>
            {SITE_LINKS.filter((l) => l.href === "/pricing" || l.href === "/how-it-works" || l.href === "/student-card").map((l) => (
              <li key={l.href}>
                <Link href={l.href} className={link}>
                  {l.label}
                </Link>
              </li>
            ))}
            <li>
              <Link href="/request" className={link}>
                Request access
              </Link>
            </li>
          </ul>
        </div>
        <div>
          <h2 className="mb-3 text-sm font-medium text-zinc-950">Company</h2>
          <ul className={col}>
            <li>
              <Link href="/about" className={link}>
                About us
              </Link>
            </li>
            <li>
              <Link href="/contact" className={link}>
                Contact
              </Link>
            </li>
            <li>
              <Link href="/login" className={link}>
                Log in
              </Link>
            </li>
          </ul>
        </div>
        <div>
          <h2 className="mb-3 text-sm font-medium text-zinc-950">Support</h2>
          <ul className={col}>
            {settings.supportEmail && (
              <li>
                <a href={`mailto:${settings.supportEmail}`} className={link}>
                  {settings.supportEmail}
                </a>
              </li>
            )}
            {settings.supportPhone && <li className="text-zinc-600">{settings.supportPhone}</li>}
            <li>
              <Link href="/contact" className={link}>
                Send us a message
              </Link>
            </li>
          </ul>
        </div>
      </div>
      <p className="mt-12 border-t border-zinc-200 pt-6 text-xs text-zinc-500">
        © {year} {settings.platformName}. All rights reserved.
      </p>
    </div>
  );
}
