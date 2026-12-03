export interface PullOptions {
  prompt: boolean;
  signal: AbortSignal;
  progress?: (message: string) => void;
}

export function gitError(stderr: string, command: string, code: number | null): Error {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const detail = lines.findLast((line) => /^(fatal|error): /i.test(line)) ?? lines.at(-1);
  return new Error(detail?.replace(/^(fatal|error): /i, "") || `git ${command} exited with status ${code}`);
}

async function pullStderr(stream: ReadableStream<Uint8Array>, progress: PullOptions["progress"]) {
  const errors: string[] = [];
  let pending = "";
  const decoder = new TextDecoder();
  const line = (text: string) => {
    const match = /^(?:remote:\s*)?([^:]+):\s*(\d{1,3})%/.exec(text.trim());
    if (match) {
      progress?.(`${match[1]} ${match[2]}%`);
    } else if (text.trim()) {
      if (errors.length === 30) errors.shift();
      errors.push(text);
    }
  };
  for await (const chunk of stream) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split(/[\r\n]/);
    pending = lines.pop() ?? "";
    for (const text of lines) line(text);
  }
  line(pending + decoder.decode());
  return errors.join("\n");
}

export async function pullCheckout(dir: string, { prompt, signal, progress }: PullOptions): Promise<void> {
  signal.throwIfAborted();
  const subprocess = Bun.spawn(
    [
      "git",
      "-C",
      dir,
      "pull",
      "--ff-only",
      "--no-rebase",
      "--no-autostash",
      "--recurse-submodules=no",
      ...(progress ? ["--progress"] : []),
    ],
    {
      detached: !prompt,
      windowsHide: !prompt,
      stdin: prompt ? "inherit" : "ignore",
      stdout: "ignore",
      stderr: "pipe",
      env: { ...process.env, LC_ALL: "C", ...(prompt ? {} : { GIT_TERMINAL_PROMPT: "0" }) },
    },
  );
  const cancel = () => {
    try {
      if (!prompt && process.platform !== "win32") process.kill(-subprocess.pid, "SIGTERM");
      else subprocess.kill("SIGTERM");
    } catch {
      // The child may have exited before the cancellation reached it.
    }
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const [code, stderr] = await Promise.all([subprocess.exited, pullStderr(subprocess.stderr, progress)]);
    signal.throwIfAborted();
    if (code !== 0) throw gitError(stderr, "pull", code);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
