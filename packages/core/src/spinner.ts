export async function withSpinner<T>(message: string, work: () => Promise<T>): Promise<T> {
  if (!process.stdout.isTTY || !process.stderr.isTTY || process.env.TERM === "dumb" || process.env.NO_COLOR)
    return work();

  const { spinner } = await import("@clack/prompts");
  const display = spinner({ output: process.stderr, withGuide: false });
  const clear = () => {
    display.clear();
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  };
  const interrupt = () => {
    clear();
    process.kill(process.pid, "SIGINT");
  };
  const terminate = () => {
    clear();
    process.kill(process.pid, "SIGTERM");
  };
  const delay = setTimeout(() => {
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", terminate);
    display.start(message);
  }, 250);

  try {
    return await work();
  } finally {
    clearTimeout(delay);
    clear();
  }
}
