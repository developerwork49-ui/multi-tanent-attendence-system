import type { Metadata } from "next";

export const metadata: Metadata = {
  title: { absolute: "Student ID card" },
  description: "Make and print your own student ID card.",
  robots: { index: false, follow: false },
};

/** Stand-alone page: no website menu, no sign-in, no links into the app. */
export default function StudentCardLayout({ children }: LayoutProps<"/student-card">) {
  return <main className="flex flex-1 flex-col bg-zinc-50">{children}</main>;
}
