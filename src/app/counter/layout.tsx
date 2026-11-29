import type { Metadata } from "next";

export const metadata: Metadata = { title: "Counter" };

/** The Counter Portal: a full-screen app with its own header (no admin menu). */
export default function CounterLayout({ children }: LayoutProps<"/counter">) {
  return <div className="flex h-dvh flex-col overflow-hidden bg-white">{children}</div>;
}
