import type { Report } from "../runner/run.js";
import type { Role, TestResult } from "../runner/types.js";

function cell(r: TestResult | undefined): string {
  if (!r) return "";
  switch (r.status) {
    case "PASS":
      return r.warnings?.length ? "✅ PASS ⚠️" : "✅ PASS";
    case "FAIL":
      return r.advisory ? "🟡 FAIL (advisory)" : "❌ FAIL";
    case "SKIP":
      return "➖ SKIP";
    case "ERROR":
      return "❗ ERROR";
  }
}

const ROLE_HEADINGS: Record<Role, string> = {
  server: "Servers",
  facilitator: "Facilitators",
  client: "Clients",
};

function table(reports: Report[], role: Role): string[] {
  // Only the tests for this role: a server report SKIPs every facilitator and client test.
  const results = (r: Report) => r.results.filter((t) => t.role === role);
  const testIds = [...new Set(reports.flatMap((r) => results(r).map((t) => t.testId)))].sort();
  const titles = new Map(reports.flatMap((r) => results(r).map((t) => [t.testId, t.title] as const)));
  const lines = [
    `| Test | ${reports.map((r) => r.implementation.name).join(" | ")} |`,
    `| --- | ${reports.map(() => "---").join(" | ")} |`,
  ];
  for (const id of testIds) {
    const cells = reports.map((r) => cell(results(r).find((t) => t.testId === id)));
    lines.push(`| **${id}** ${titles.get(id) ?? ""} | ${cells.join(" | ")} |`);
  }
  return lines;
}

/**
 * Compatibility grid: a table per role, one row per test of that role and one
 * column per implementation of that role. Used for the scheduled conformance
 * run's job summary and docs/RESULTS.md.
 */
export function formatCompatGrid(reports: Report[]): string {
  if (reports.length === 0) return "_No reports found._\n";
  const sorted = [...reports].sort((a, b) => a.implementation.name.localeCompare(b.implementation.name));
  const roles = (["server", "facilitator", "client"] as const).filter((role) =>
    sorted.some((r) => r.implementation.role === role),
  );

  const lines: string[] = [];
  for (const role of roles) {
    if (roles.length > 1) lines.push(`### ${ROLE_HEADINGS[role]}`, "");
    lines.push(
      ...table(
        sorted.filter((r) => r.implementation.role === role),
        role,
      ),
      "",
    );
  }
  for (const r of sorted) {
    // Count only the tests for the implementation's role, not the other roles' SKIPs.
    const own = r.results.filter((t) => t.role === r.implementation.role);
    const n = (pred: (t: TestResult) => boolean) => own.filter(pred).length;
    lines.push(
      `- **${r.implementation.name}** (${r.implementation.version ?? r.implementation.role}): ` +
        `${n((t) => t.status === "PASS")} of ${own.length} pass, ` +
        `${n((t) => t.status === "FAIL" && !t.advisory)} fail, ` +
        `${n((t) => t.status === "FAIL" && t.advisory)} advisory fail, ` +
        `${n((t) => t.status === "SKIP")} skip, ${n((t) => t.status === "ERROR")} error`,
    );
  }
  lines.push("");
  lines.push(
    `Spec \`${sorted[0]!.specCommit.slice(0, 7)}\`, suite ${sorted[0]!.suiteVersion}. ` +
      "⚠️ means the test passed with should-level warnings. Advisory failures are on tests where the spec " +
      "is ambiguous. SKIP means the implementation lacks a feature the test needs. ERROR means our setup " +
      "could not run the test, and it does not count against the implementation.",
  );
  return lines.join("\n") + "\n";
}
