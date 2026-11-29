import { formatResultLines } from "../report/text.js";
import type { Style } from "../report/style.js";
import type { RunHooks } from "../runner/run.js";

// The mascot: a little coin that says 402.
const MASCOT = ["  ▄▄▄▄▄  ", " █ ● ● █ ", " █ 402 █ ", "  ▀▀▀▀▀  "];

const LOGO = [
  "██╗  ██╗██╗  ██╗ ██████╗ ██████╗ ",
  "╚██╗██╔╝██║  ██║██╔═████╗╚════██╗",
  " ╚███╔╝ ███████║██║██╔██║ █████╔╝",
  " ██╔██╗ ╚════██║████╔╝██║██╔═══╝ ",
  "██╔╝ ██╗     ██║╚██████╔╝███████╗",
  "╚═╝  ╚═╝     ╚═╝ ╚═════╝ ╚══════╝",
];

export interface BannerInfo {
  suiteVersion: string;
  specCommit: string;
  name: string;
  role: string;
  url: string;
  testCount: number;
}

/** The startup banner: the mascot beside the logo, then what is about to run. */
export function formatBanner(info: BannerInfo, s: Style): string {
  const top = Math.floor((LOGO.length - MASCOT.length) / 2);
  const blank = " ".repeat(MASCOT[0]!.length);
  const lines = LOGO.map((row, i) => {
    const m = MASCOT[i - top];
    return `${m ? s.yellow(m) : blank}  ${s.cyan(row)}`;
  });
  const indent = " ".repeat(blank.length + 2);
  lines.push(
    "",
    `${indent}${s.bold(`conformance ${info.suiteVersion}`)} ${s.dim(`· spec ${info.specCommit.slice(0, 7)}`)}`,
    `${indent}${info.name} ${s.dim(`(${info.role}) at ${info.url}`)}`,
    `${indent}${s.dim(`${info.testCount} test(s) to run`)}`,
  );
  return lines.join("\n");
}

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

interface Out {
  write(chunk: string): unknown;
  isTTY?: boolean;
}

/**
 * Prints each test's result as soon as it finishes. On a terminal it also shows a spinner with the
 * running test and how long it has taken, so a test that waits on a slow facilitator does not look stuck.
 */
export function createProgress(out: Out, s: Style): RunHooks & { stop(): void } {
  const live = out.isTTY === true;
  let timer: ReturnType<typeof setInterval> | undefined;
  let frame = 0;
  let current = "";
  let started = 0;

  const clear = () => {
    if (live) out.write("\r\x1b[2K");
  };
  const draw = () => {
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    out.write(`\r\x1b[2K${s.cyan(FRAMES[frame++ % FRAMES.length]!)} ${current} ${s.dim(`${secs}s`)}`);
  };
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
    clear();
  };

  return {
    onTestStart(def, index, total) {
      if (!live) return;
      current = `${s.dim(`[${index + 1}/${total}]`)} ${s.bold(def.id)} ${def.title}`;
      started = Date.now();
      draw();
      timer = setInterval(draw, 80);
      timer.unref?.();
    },
    onTestEnd(result) {
      stop();
      out.write(formatResultLines(result, s).join("\n") + "\n");
    },
    stop,
  };
}
