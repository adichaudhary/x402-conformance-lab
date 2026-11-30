import { describe, expect, it } from "vitest";
import { createProgress, formatBanner } from "../../src/cli/ui.js";
import { colorWanted, createStyle, plain } from "../../src/report/style.js";
import { formatResultLines, formatSummary } from "../../src/report/text.js";
import type { TestResult } from "../../src/runner/types.js";
import type { TestDefinition } from "../../src/runner/types.js";

const result: TestResult = {
  testId: "SRV-09",
  title: "Wrong asset is rejected",
  role: "server",
  severity: "high",
  advisory: false,
  specRef: "https://example.com",
  startedAt: new Date(0).toISOString(),
  durationMs: 12,
  status: "FAIL",
  assertions: [
    { id: "not-2xx", level: "must", status: "FAIL", description: "not a success", message: "got 200" },
    { id: "ok", level: "must", status: "PASS", description: "fine" },
  ],
} as TestResult;

describe("colorWanted", () => {
  it("follows NO_COLOR, FORCE_COLOR and the TTY", () => {
    expect(colorWanted({ isTTY: true }, {})).toBe(true);
    expect(colorWanted({ isTTY: false }, {})).toBe(false);
    expect(colorWanted({ isTTY: true }, { NO_COLOR: "1" })).toBe(false);
    expect(colorWanted({ isTTY: false }, { FORCE_COLOR: "1" })).toBe(true);
    expect(colorWanted({ isTTY: true }, { FORCE_COLOR: "0" })).toBe(false);
  });
});

describe("text report", () => {
  it("has no escape codes without color", () => {
    const lines = formatResultLines(result, plain);
    expect(lines[0]).toBe("✗ SRV-09  FAIL            Wrong asset is rejected  [high, 12ms]");
    expect(lines[1]).toBe("    ✗ not-2xx (must): got 200");
    expect(lines).toHaveLength(2);
  });

  it("colors a failure red", () => {
    const line = formatResultLines(result, createStyle(true))[0]!;
    expect(line).toContain("\x1b[31m");
  });

  it("summarizes the counts", () => {
    expect(formatSummary({ total: 3, pass: 2, fail: 1, skip: 0, error: 0, advisoryFail: 0 })).toBe(
      "3 test(s): 2 passed, 1 failed, 0 advisory failure(s), 0 skipped, 0 error(s)",
    );
  });
});

describe("banner", () => {
  it("shows the logo, the mascot and what will run", () => {
    const banner = formatBanner(
      {
        suiteVersion: "0.0.1",
        specCommit: "e95b06661e1a",
        name: "demo",
        role: "server",
        url: "http://localhost:4021",
        testCount: 5,
      },
      plain,
    );
    expect(banner).toContain("█ 402 █");
    expect(banner).toContain("╚═╝  ╚═╝");
    expect(banner).toContain("spec e95b066");
    expect(banner).toContain("5 test(s) to run");
  });
});

describe("progress", () => {
  const def = { id: "SRV-09", title: "Wrong asset is rejected" } as TestDefinition;

  it("prints each result as it finishes and no spinner off a terminal", () => {
    let out = "";
    const progress = createProgress({ write: (c: string) => (out += c), isTTY: false }, plain, {});
    progress.onTestStart!(def, 0, 1);
    progress.onTestEnd!(result, 0, 1);
    progress.stop();
    expect(out).toBe(
      "✗ SRV-09  FAIL            Wrong asset is rejected  [high, 12ms]\n    ✗ not-2xx (must): got 200\n",
    );
  });

  it("draws a spinner on a terminal and clears it before the result", () => {
    let out = "";
    const progress = createProgress({ write: (c: string) => (out += c), isTTY: true }, plain, {});
    progress.onTestStart!(def, 0, 2);
    expect(out).toContain("[1/2] SRV-09 Wrong asset is rejected");
    progress.onTestEnd!(result, 0, 2);
    progress.stop();
    expect(out).toContain("\r\x1b[2K✗ SRV-09");
  });

  it("cuts the spinner line to the terminal width", () => {
    const writes: string[] = [];
    const progress = createProgress(
      { write: (c: string) => writes.push(c), isTTY: true, columns: 40 },
      plain,
      {},
    );
    progress.onTestStart!(
      {
        id: "SRV-02",
        title: "Accepts entries have required fields, CAIP-2 networks, atomic amounts",
      } as TestDefinition,
      0,
      27,
    );
    progress.stop();
    const line = writes[0]!.replace("\r\x1b[2K", "");
    expect(line.length).toBeLessThanOrEqual(39);
    expect(line).toContain("…");
  });

  it("shows no spinner when TERM is dumb", () => {
    let out = "";
    const progress = createProgress({ write: (c: string) => (out += c), isTTY: true }, plain, {
      TERM: "dumb",
    });
    progress.onTestStart!(def, 0, 1);
    progress.onTestEnd!(result, 0, 1);
    progress.stop();
    expect(out).not.toContain("\x1b");
  });
});
