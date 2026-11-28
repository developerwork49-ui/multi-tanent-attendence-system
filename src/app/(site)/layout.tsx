import type { Metadata } from "next";
import { getPlatformSettings } from "@/lib/settings";
import { SiteFooter, SiteHeader } from "@/components/site/site-chrome";

export async function generateMetadata(): Promise<Metadata> {
  const { platformName } = await getPlatformSettings();
  return {
    title: { default: `${platformName} · School management and attendance`, template: `%s · ${platformName}` },
    description: "School management and attendance software: card scanning, a digital attendance register, student records and simple plans.",
  };
}

/** Public website: header, page, footer. */
export default function SiteLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex flex-1 flex-col bg-white">
      <SiteHeader />
      <main className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  );
}
