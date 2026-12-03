import { basename } from "node:path";
import pc from "picocolors";

export type UpdateState =
  | "Queued"
  | "Updating"
  | "Pulling"
  | "Verifying"
  | "Finished"
  | "Already up to date"
  | "Failed"
  | "Skipped"
  | "Cancelled";

export interface UpdateRow {
  dir: string;
  state: UpdateState;
  detail?: string;
  stash?: { hash: string; selector: string };
}

const frames = ["◐", "◓", "◑", "◒"];

function safe(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, " ");
}

function isActive(row: UpdateRow): boolean {
  return row.state === "Pulling" || row.state === "Updating" || row.state === "Verifying";
}

function rowText(row: UpdateRow, frame?: string): string {
  const active = isActive(row);
  const icon = (active && frame) || "•";
  const state = row.state === "Failed" ? pc.red(row.state) : active ? pc.cyan(row.state) : row.state;
  const stash = row.stash ? `stashed ${row.stash.selector}` : "";
  const detail = [row.detail, stash].filter(Boolean).join(" · ");
  return `${pc.bold(safe(basename(row.dir)))}  ${icon}  ${state}${detail ? `  •  ${safe(detail)}` : ""}`;
}

export function isUpdateTerminal(): boolean {
  return Boolean(process.stdout.isTTY && process.stderr.isTTY && process.env.TERM !== "dumb");
}

export function updateView(rows: UpdateRow[], interactive: boolean) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let frame = 0;
  const restore = () => {
    if (!interactive) return;
    process.stdout.write("\x1b[?25h\x1b[?1049l");
    process.off("exit", restore);
  };
  if (interactive) {
    process.stdout.write("\x1b[?1049h\x1b[?25l");
    process.once("exit", restore);
    const render = () => {
      const width = Math.max(1, (process.stdout.columns || 80) - 1);
      const available = Math.max(1, (process.stdout.rows || 24) - 2);
      // On short terminals keep active rows visible and print all results on exit.
      const visible =
        rows.length <= available
          ? rows
          : [...rows.filter(isActive), ...rows.filter((row) => !isActive(row))].slice(0, available - 1);
      const spin = frames[frame++ % frames.length];
      const lines = visible.map((row) => Bun.sliceAnsi(rowText(row, spin), 0, width));
      if (visible.length < rows.length) lines.push(`${rows.length - visible.length} more checkouts`);
      process.stdout.write(`\x1b[H\x1b[J${lines.join("\n")}`);
    };
    render();
    timer = setInterval(render, 100);
  }

  return () => {
    clearInterval(timer);
    restore();
    for (const row of rows) console.log(rowText(row));
    for (const row of rows) {
      if (row.stash)
        console.log(`  Stashed in ${safe(row.dir)}: ${safe(row.stash.selector)} (${row.stash.hash})`);
    }
  };
}
