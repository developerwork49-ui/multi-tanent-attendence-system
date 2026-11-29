import type { NavItem } from "@/components/side-nav";

/** School Admin menu. */
export const SCHOOL_NAV: NavItem[] = [
  { href: "/school", label: "Dashboard", icon: "dashboard", exact: true },
  { href: "/school/scan", label: "Scan QR", icon: "scan" },
  { href: "/school/attendance", label: "Register", icon: "register" },
  { href: "/school/reports", label: "Reports", icon: "chart" },
  { href: "/school/students", label: "Students", icon: "students" },
  { href: "/school/teachers", label: "Teachers", icon: "userCheck" },
  { href: "/school/classes", label: "Classes", icon: "classes" },
  { href: "/school/import", label: "Import", icon: "import" },
  { href: "/school/cards", label: "Cards", icon: "cards" },
  { href: "/school/plan", label: "My plan", icon: "plans" },
  { href: "/school/notifications", label: "Notifications", icon: "bell" },
  { href: "/school/counters", label: "Counter logins", icon: "scan" },
  { href: "/school/settings", label: "Settings", icon: "settings" },
];
