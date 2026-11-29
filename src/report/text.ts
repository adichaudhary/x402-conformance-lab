import type { Report } from "../runner/run.js";
import type { Status, TestResult } from "../runner/types.js";
import { plain, type Style } from "./style.js";

const MARK: Record<Status, string> = { PASS: "✓", FAIL: "✗", SKIP: "-", ERROR: "!" };

function paintStatus(status: Status, advisory: boolean, s: Style): (text: string) => string {
  if (status === "PASS") return s.green;
  if (status === "FAIL") return advisory ? s.yellow : s.red;
  if (status === "ERROR") return s.magenta;
  return s.dim;
}

/** The result line for one test, plus a line for each assertion that did not pass. */
export function formatResultLines(r: TestResult, s: Style = plain): string[] {
  const lines: string[] = [];
  const advisory = r.advisory && r.status === "FAIL";
  const tag = advisory ? "FAIL (advisory)" : r.status;
  const paint = paintStatus(r.status, r.advisory, s);
  lines.push(
    `${paint(MARK[r.status])} ${s.bold(r.testId)}  ${paint(tag.padEnd(15))} ${r.title}  ` +
      s.dim(`[${r.severity}, ${r.durationMs}ms]`),
  );
  for (const a of r.assertions) {
    if (a.status === "PASS") continue;
    const level = a.level === "should" ? "should" : "must";
    const mark =
      a.level === "should" ? s.yellow(MARK[a.status]) : paintStatus(a.status, false, s)(MARK[a.status]);
    lines.push(`    ${mark} ${a.id} ${s.dim(`(${level})`)}: ${a.message ?? a.description}`);
  }
  if (r.skipReason) lines.push(s.dim(`    skipped: ${r.skipReason}`));
  if (r.error) lines.push(s.magenta(`    error: ${r.error.message}`));
  if (r.warnings?.length)
    lines.push(s.yellow(`    ${r.warnings.length} warning(s) from should-level assertions`));
  return lines;
}

export function formatHeader(
  report: Pick<Report, "suiteVersion" | "specCommit" | "implementation">,
): string[] {
  const impl = report.implementation;
  return [
    `x402 conformance ${report.suiteVersion}  (spec ${report.specCommit.slice(0, 7)})`,
    `Implementation: ${impl.name} (${impl.role}) at ${impl.url}`,
  ];
}

export function formatSummary(summary: Report["summary"], s: Style = plain): string {
  const part = (n: number, label: string, paint: (t: string) => string) =>
    n > 0 ? paint(`${n} ${label}`) : `${n} ${label}`;
  return (
    `${s.bold(`${summary.total} test(s)`)}: ${part(summary.pass, "passed", s.green)}, ` +
    `${part(summary.fail, "failed", s.red)}, ${part(summary.advisoryFail, "advisory failure(s)", s.yellow)}, ` +
    `${summary.skip} skipped, ${part(summary.error, "error(s)", s.magenta)}`
  );
}

/** Human-readable summary for stdout. */
export function formatTextReport(report: Report, s: Style = plain): string {
  const lines: string[] = [...formatHeader(report), ""];
  for (const r of report.results) lines.push(...formatResultLines(r, s));
  lines.push("", formatSummary(report.summary, s));
  return lines.join("\n");
}
