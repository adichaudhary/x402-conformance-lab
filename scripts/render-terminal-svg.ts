/* eslint-disable no-control-regex -- this script parses ANSI color codes on purpose */
/**
 * Draws a JSON report as a terminal screenshot (SVG), using the CLI's own banner
 * and result formatting with color on. Used for the image in the README.
 *
 *   npx tsx scripts/render-terminal-svg.ts <report.json> <out.svg>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { formatBanner } from "../src/cli/ui.js";
import { createStyle } from "../src/report/style.js";
import { formatResultLines, formatSummary } from "../src/report/text.js";
import type { Report } from "../src/runner/run.js";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: render-terminal-svg <report.json> <out.svg>");
  process.exit(2);
}

const report = JSON.parse(readFileSync(input, "utf8")) as Report;
const s = createStyle(true);
const impl = report.implementation;
const text = [
  `$ npx x402-conformance run --config configs/implementations/${impl.name}.json`,
  "",
  formatBanner(
    {
      suiteVersion: report.suiteVersion,
      specCommit: report.specCommit,
      name: impl.name,
      role: impl.role,
      url: impl.url,
      testCount: report.results.length,
    },
    s,
  ),
  "",
  ...report.results.flatMap((r) => formatResultLines({ ...r, durationMs: Math.round(r.durationMs) }, s)),
  "",
  formatSummary(report.summary, s),
].join("\n");

const COLORS: Record<number, string> = {
  31: "#ff7b72",
  32: "#3fb950",
  33: "#d29922",
  34: "#58a6ff",
  35: "#bc8cff",
  36: "#39c5cf",
};
const FG = "#e6edf3";
const DIM = "#8b949e";

interface Run {
  text: string;
  color: string;
  bold: boolean;
}

/** Splits one line of ANSI text into runs of the same style. */
function parse(line: string): Run[] {
  const runs: Run[] = [];
  let color = FG;
  let bold = false;
  let dim = false;
  for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
    const m = /^\x1b\[([0-9;]*)m$/.exec(part);
    if (m) {
      for (const code of m[1]!.split(";").map(Number)) {
        if (code === 0) [color, bold, dim] = [FG, false, false];
        else if (code === 1) bold = true;
        else if (code === 2) dim = true;
        else if (code === 22) [bold, dim] = [false, false];
        else if (code === 39) color = FG;
        else if (COLORS[code]) color = COLORS[code]!;
      }
    } else if (part) {
      runs.push({ text: part, color: dim && color === FG ? DIM : color, bold });
    }
  }
  return runs;
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const CW = 8.4; // character width
const LH = 18; // line height: tight enough that the block-letter logo has no gaps
const PAD = 20;
const BAR = 36;
const lines = text.split("\n");
const cols = Math.max(...lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").length));
const width = Math.ceil(cols * CW + PAD * 2);
const height = Math.ceil(lines.length * LH + PAD * 2 + BAR);

const body: string[] = [];
lines.forEach((line, i) => {
  const y = BAR + PAD + (i + 1) * LH - 5;
  let col = 0;
  for (const run of parse(line)) {
    // One element per word: textLength pins each to the character grid, so the logo
    // and columns line up whatever monospace font the viewer has.
    for (const word of run.text.split(/( +)/)) {
      const len = [...word].length;
      if (word.trim()) {
        body.push(
          `<text x="${(PAD + col * CW).toFixed(1)}" y="${y}" fill="${run.color}"` +
            `${run.bold ? ' font-weight="bold"' : ""} textLength="${(len * CW).toFixed(1)}" lengthAdjust="spacingAndGlyphs">` +
            `${esc(word)}</text>`,
        );
      }
      col += len;
    }
  }
});

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="x402 conformance run against ${esc(impl.name)}: ${report.summary.pass} of ${report.summary.total} pass">
<rect width="${width}" height="${height}" rx="10" fill="#0d1117"/>
<rect width="${width}" height="${BAR}" rx="10" fill="#161b22"/>
<rect y="${BAR - 10}" width="${width}" height="10" fill="#161b22"/>
<circle cx="20" cy="18" r="6" fill="#ff5f56"/><circle cx="40" cy="18" r="6" fill="#ffbd2e"/><circle cx="60" cy="18" r="6" fill="#27c93f"/>
<g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, 'DejaVu Sans Mono', monospace" font-size="15" xml:space="preserve">
${body.join("\n")}
</g>
</svg>
`;
writeFileSync(output, svg);
console.log(`Wrote ${output} (${width}x${height})`);
