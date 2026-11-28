/** "Grade 5" + "A" -> "Grade 5 - A"; no section -> "Grade 5". Must match the database CHECK rule. */
export function classDisplayName(grade: string, section: string | null): string {
  return section ? `${grade} - ${section}` : grade;
}

/** Splits an imported class cell: "Grade 5 - A" -> grade "Grade 5", section "A". */
export function splitClassName(name: string): { grade: string; section: string | null } {
  const m = /^(.*\S) - ([^\s-][^-]*\S|[^\s-])$/.exec(name);
  if (m && m[2].length <= 50 && m[1].length <= 100) return { grade: m[1], section: m[2] };
  return { grade: name, section: null };
}
