import { basename } from "node:path";
import pc from "picocolors";

export type UpdateState =
  | "Queued"
  | "Updating"
  | "Pulling"
  | "Verifying"
  | "Finished"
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
  let drawn = 0;
  let columns: number | undefined;
  let height: number | undefined;
  const rewind = () => (drawn ? `\x1b[${drawn}A` : "");
  const sameSize = () => columns === process.stdout.columns && height === process.stdout.rows;

  if (interactive) {
    const render = () => {
      // After a resize the terminal may have reflowed our previous rows.
      if (!sameSize()) drawn = 0;
      columns = process.stdout.columns;
      height = process.stdout.rows;
      const width = Math.max(1, (columns || 80) - 1);
      const available = Math.max(1, (height || 24) - 2);
      // On short terminals keep active rows visible and print all results on exit.
      const visible =
        rows.length <= available
          ? rows
          : [...rows.filter(isActive), ...rows.filter((row) => !isActive(row))].slice(0, available - 1);
      const spin = frames[frame++ % frames.length];
      const lines = visible.map((row) => rowText(row, spin));
      if (visible.length < rows.length) lines.push(`${rows.length - visible.length} more checkouts`);
      const output = lines.map((line) => `\r${Bun.sliceAnsi(line, 0, width)}\x1b[K\n`).join("");
      process.stdout.write(rewind() + output);
      drawn = lines.length;
    };
    render();
    timer = setInterval(render, 100);
  }

  return () => {
    clearInterval(timer);
    if (drawn && sameSize()) process.stdout.write(rewind() + "\r\x1b[K\n".repeat(drawn) + rewind());
    for (const row of rows) console.log(rowText(row));
    for (const row of rows) {
      if (row.stash)
        console.log(`  Stashed in ${safe(row.dir)}: ${safe(row.stash.selector)} (${row.stash.hash})`);
    }
  };
}
