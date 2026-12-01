import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CancelledResult, Part, PartData, Store, ValetEvents, ValetSignals } from "@valethq/sdk";
import { createCoreBus, type CoreBus, openStore, type OpenedStore } from "../src/index";

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isCancelled(value: unknown): value is CancelledResult {
  return typeof value === "object" && value !== null && (value as { cancelled?: boolean }).cancelled === true;
}

let bus: CoreBus;
let store: OpenedStore;
let view: Store;

beforeEach(async () => {
  bus = createCoreBus({ logger });
  const valetHome = mkdtempSync(join(tmpdir(), "valet-store-fixes-"));
  store = await openStore({ valetHome, dbPath: ":memory:", bus, logger });
  view = store.forPlugin("valet-test");
});

async function makeProject() {
  const project = await view.projects.create({ name: "helper", workspaceDir: "/tmp/ws" });
  if (isCancelled(project)) throw new Error("project.create cancelled");
  return project;
}

async function makeSession(projectId: string) {
  const session = await view.sessions.create({ projectId, title: "t" });
  if (isCancelled(session)) throw new Error("session.create cancelled");
  return session;
}

function partRow(partId: string): { type: string; data: PartData; status: string } {
  const row = store.db
    .query<{ type: string; data: string; status: string }, string>(
      "SELECT type, data, status FROM parts WHERE id = ?",
    )
    .get(partId);
  if (!row) throw new Error(`missing part ${partId}`);
  return { type: row.type, data: JSON.parse(row.data) as PartData, status: row.status };
}

describe("message seq", () => {
  test("a page batches part reads and preserves empty messages, live text and part order", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    const other = await makeSession(project.id);
    for (const sessionId of [session.id, other.id]) {
      for (let seq = 1; seq <= 5; seq++) {
        await view.messages.create({
          sessionId,
          role: "user",
          parts: seq === 3 ? [] : [{ type: "text", text: `${sessionId}/${seq}` }],
        });
      }
    }
    const last = view.messages.list(session.id, { beforeSeq: 5, limit: 1 })[0];
    if (!last) throw new Error("missing fixture message");
    const writer = view.messages.openPart(last.message.id, { type: "text", text: "" });
    writer.append("pending");
    const query = spyOn(store.db, "query");
    try {
      const page = view.messages.list(session.id, { beforeSeq: 5, limit: 3 });
      expect(query).toHaveBeenCalledTimes(2);
      expect(page.map((entry) => entry.message.seq)).toEqual([2, 3, 4]);
      expect(page.map((entry) => entry.parts.map((p) => p.data))).toEqual([
        [{ type: "text", text: `${session.id}/2` }],
        [],
        [
          { type: "text", text: `${session.id}/4` },
          { type: "text", text: "pending" },
        ],
      ]);
      expect(view.messages.list(session.id, { limit: 0 })).toEqual([]);
    } finally {
      query.mockRestore();
      writer.close("complete");
    }
  });

  test("concurrent creates with an async before hook get distinct seqs", async () => {
    bus.forPlugin("valet-agent").before("message.create", async () => {});
    const seen: number[] = [];
    bus.forPlugin("valet-watch").after("message.create", (e) => {
      seen.push(e.payload.message.seq);
    });
    const project = await makeProject();
    const session = await makeSession(project.id);
    const [first, second] = await Promise.all([
      view.messages.create({ sessionId: session.id, role: "user", parts: [{ type: "text", text: "a" }] }),
      view.messages.create({ sessionId: session.id, role: "user", parts: [{ type: "text", text: "b" }] }),
    ]);
    if (isCancelled(first) || isCancelled(second)) throw new Error("cancelled");
    expect(first.message.seq).toBe(1);
    expect(second.message.seq).toBe(2);
    expect(seen).toEqual([1, 2]);
    expect(view.messages.list(session.id).map((row) => row.message.seq)).toEqual([1, 2]);
  });

  test("a before hook can create a message in the same session", async () => {
    const seen: { role: string; seq: number }[] = [];
    bus.forPlugin("valet-watch").after("message.create", (e) => {
      seen.push({ role: e.payload.message.role, seq: e.payload.message.seq });
    });
    bus.forPlugin("valet-agent").before("message.create", async (e) => {
      if (e.payload.message.role !== "user") return;
      await view.sessions.update(e.payload.message.sessionId, { title: "from-hook" });
      const nested = await view.messages.create({
        sessionId: e.payload.message.sessionId,
        role: "system",
        parts: [{ type: "notice", level: "info", text: "cmd" }],
      });
      if (isCancelled(nested)) throw new Error("nested cancelled");
    });
    const project = await makeProject();
    const session = await makeSession(project.id);
    const created = await view.messages.create({
      sessionId: session.id,
      role: "user",
      parts: [{ type: "text", text: "hi" }],
    });
    if (isCancelled(created)) throw new Error("cancelled");
    expect(view.sessions.get(session.id)?.title).toBe("from-hook");
    expect(view.messages.list(session.id).map((row) => [row.message.role, row.message.seq])).toEqual([
      ["system", 1],
      ["user", 2],
    ]);
    expect(seen).toContainEqual({ role: "system", seq: 1 });
    expect(seen).toContainEqual({ role: "user", seq: 2 });
    expect(created.message.seq).toBe(2);
  });

  test("an after hook can create a message in the same session", async () => {
    bus.forPlugin("valet-agent").after("message.create", async (e) => {
      if (e.payload.message.meta?.hook === true) return;
      const nested = await view.messages.create({
        sessionId: e.payload.message.sessionId,
        role: "system",
        meta: { hook: true },
        parts: [],
      });
      if (isCancelled(nested)) throw new Error("nested cancelled");
    });
    const project = await makeProject();
    const session = await makeSession(project.id);
    const created = await view.messages.create({
      sessionId: session.id,
      role: "user",
      parts: [],
    });
    if (isCancelled(created)) throw new Error("cancelled");
    expect(view.messages.list(session.id).map((row) => [row.message.role, row.message.seq])).toEqual([
      ["user", 1],
      ["system", 2],
    ]);
  });

  test("concurrent creates publish the frozen committed message on a dev-mode bus", async () => {
    const devBus = createCoreBus({ logger, dev: true });
    const valetHome = mkdtempSync(join(tmpdir(), "valet-store-fixes-dev-"));
    const devStore = await openStore({ valetHome, dbPath: ":memory:", bus: devBus, logger });
    const devView = devStore.forPlugin("valet-test");
    devBus.forPlugin("valet-agent").before("message.create", async () => {});
    const seen: number[] = [];
    const frozen: boolean[] = [];
    devBus.forPlugin("valet-watch").after("message.create", (e) => {
      seen.push(e.payload.message.seq);
      frozen.push(Object.isFrozen(e.payload) && Object.isFrozen(e.payload.message));
    });
    const project = await devView.projects.create({ name: "helper", workspaceDir: "/tmp/ws" });
    if (isCancelled(project)) throw new Error("cancelled");
    const session = await devView.sessions.create({ projectId: project.id });
    if (isCancelled(session)) throw new Error("cancelled");
    const [first, second] = await Promise.all([
      devView.messages.create({ sessionId: session.id, role: "user", parts: [] }),
      devView.messages.create({ sessionId: session.id, role: "user", parts: [] }),
    ]);
    if (isCancelled(first) || isCancelled(second)) throw new Error("cancelled");
    expect([first.message.seq, second.message.seq]).toEqual([1, 2]);
    expect(devView.messages.list(session.id).map((row) => row.message.seq)).toEqual([1, 2]);
    expect(seen).toEqual([1, 2]);
    expect(frozen).toEqual([true, true]);
    devStore.close();
  });
});

describe("project and session updates", () => {
  test("dev mode freezes committed event snapshots without freezing update results", async () => {
    const devBus = createCoreBus({ logger, dev: true });
    const devStore = await openStore({
      valetHome: mkdtempSync(join(tmpdir(), "valet-store-updates-dev-")),
      dbPath: ":memory:",
      bus: devBus,
      logger,
    });
    try {
      const view = devStore.forPlugin("valet-test");
      const project = await view.projects.create({
        name: "helper",
        workspaceDir: "/tmp/ws",
        settings: { persona: "kept" },
      });
      if (isCancelled(project)) throw new Error("cancelled");
      const session = await view.sessions.create({ projectId: project.id });
      if (isCancelled(session)) throw new Error("cancelled");
      const records: Array<object> = [];
      const watch = devBus.forPlugin("valet-watch");
      watch.after("project.update", ({ payload }) => {
        expect(Object.isFrozen(payload.project.settings)).toBe(true);
        records.push(payload.project);
      });
      watch.after("session.update", ({ payload }) => {
        records.push(payload.session);
      });
      const updatedProject = await view.projects.update(project.id, {
        name: "renamed",
        settings: { toJSON: () => ({ persona: "from plugin" }) },
      });
      const updatedSession = await view.sessions.update(session.id, { title: "new" });
      if (isCancelled(updatedProject) || isCancelled(updatedSession)) throw new Error("cancelled");
      expect(records).toEqual([updatedProject, updatedSession]);
      expect(records.map(Object.isFrozen)).toEqual([true, true]);
      expect([updatedProject, updatedSession].map(Object.isFrozen)).toEqual([false, false]);
      expect(Object.isFrozen(updatedSession.settings)).toBe(false);
      expect(view.projects.get(project.id)?.settings).toEqual({ persona: "from plugin" });
    } finally {
      devStore.close();
    }
  });

  test("concurrent project updates keep each patched field", async () => {
    bus.forPlugin("valet-agent").before("project.update", async () => {});
    const seen: ValetEvents["project.update"][] = [];
    bus.forPlugin("valet-watch").after("project.update", (e) => {
      seen.push(e.payload);
    });
    const project = await makeProject();
    const [named, tuned] = await Promise.all([
      view.projects.update(project.id, { name: "renamed" }),
      view.projects.update(project.id, { workspaceDir: "/tmp/elsewhere", settings: { persona: "x" } }),
    ]);
    if (isCancelled(named) || isCancelled(tuned)) throw new Error("cancelled");
    const got = view.projects.get(project.id);
    expect(got?.name).toBe("renamed");
    expect(got?.workspaceDir).toBe("/tmp/elsewhere");
    expect(got?.settings).toEqual({ persona: "x" });
    expect(seen).toEqual([{ project: named }, { project: tuned }]);
  });

  test("concurrent session updates keep each patched field", async () => {
    bus.forPlugin("valet-agent").before("session.update", async () => {});
    const seen: ValetEvents["session.update"][] = [];
    bus.forPlugin("valet-watch").after("session.update", (e) => {
      seen.push(e.payload);
    });
    const project = await makeProject();
    const session = await makeSession(project.id);
    const [titled, colored] = await Promise.all([
      view.sessions.update(session.id, { title: "A" }),
      view.sessions.update(session.id, { color: "red", status: "running" }),
    ]);
    if (isCancelled(titled) || isCancelled(colored)) throw new Error("cancelled");
    const got = view.sessions.get(session.id);
    expect(got?.title).toBe("A");
    expect(got?.color).toBe("red");
    expect(got?.status).toBe("running");
    expect(seen).toEqual([
      { session: titled, patch: { title: "A" } },
      { session: colored, patch: { color: "red", status: "running" } },
    ]);
  });

  test("session update reapplies a before-hook edit onto the fresh row", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    let waiting = false;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    bus.forPlugin("valet-rewriter").before("session.update", async (e) => {
      if (e.payload.patch.title === undefined) return;
      e.payload = { session: { ...e.payload.session, color: "blue" }, patch: e.payload.patch };
      waiting = true;
      await gate;
    });
    const pending = view.sessions.update(session.id, { title: "T" });
    while (!waiting) await tick();
    const status = await view.sessions.update(session.id, { status: "archived" });
    if (isCancelled(status)) throw new Error("cancelled");
    release();
    const titled = await pending;
    if (isCancelled(titled)) throw new Error("cancelled");
    const got = view.sessions.get(session.id);
    expect(got?.title).toBe("T");
    expect(got?.color).toBe("blue");
    expect(got?.status).toBe("archived");
  });
});

describe("runs", () => {
  test("a usage patch on a finished run does not emit run.end", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    const run = view.runs.create({ sessionId: session.id, role: "owner" });
    view.runs.update(run.id, { status: "running" });
    view.runs.update(run.id, { status: "complete", usage: { inputTokens: 1 } });
    await tick();
    const updates = { n: 0 };
    const ended = { n: 0 };
    bus.forPlugin("valet-watch").before("run.update", () => {
      updates.n += 1;
    });
    bus.forPlugin("valet-watch").before("run.end", () => {
      ended.n += 1;
    });
    view.runs.update(run.id, { usage: { outputTokens: 4 } });
    await tick();
    expect(updates.n).toBe(1);
    expect(ended.n).toBe(0);
    expect(view.runs.get(run.id)?.status).toBe("complete");
    expect(view.runs.get(run.id)?.usage).toEqual({ inputTokens: 1, outputTokens: 4 });
  });

  test("cancel leaves an already terminal run unchanged and does not emit run.end", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    const done = view.runs.create({ sessionId: session.id, role: "owner" });
    view.runs.update(done.id, { status: "complete" });
    await tick();
    const ended = { n: 0 };
    bus.forPlugin("valet-watch").before("run.end", () => {
      ended.n += 1;
    });
    await view.runs.cancel(done.id, "user");
    await tick();
    expect(view.runs.get(done.id)?.status).toBe("complete");
    expect(ended.n).toBe(0);

    const live = view.runs.create({ sessionId: session.id, role: "owner" });
    view.runs.update(live.id, { status: "running" });
    await view.runs.cancel(live.id, "user");
    await tick();
    expect(view.runs.get(live.id)?.status).toBe("cancelled");
    expect(ended.n).toBe(1);
    await view.runs.cancel(live.id, "user");
    await tick();
    expect(view.runs.get(live.id)?.status).toBe("cancelled");
    expect(ended.n).toBe(1);
  });
});

describe("parts", () => {
  test("a delta follows the current part type after replacement", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    const created = await view.messages.create({
      sessionId: session.id,
      role: "assistant",
      status: "streaming",
      parts: [],
    });
    if (isCancelled(created)) throw new Error("cancelled");
    const deltas: ValetSignals["message.delta"][] = [];
    bus.forPlugin("valet-watch").onSignal("message.delta", (delta) => {
      deltas.push(delta);
    });
    const writer = view.messages.openPart(created.message.id, { type: "notice", level: "info", text: "a" });
    writer.replace({ type: "reasoning", text: "bb" });
    writer.append("c");
    writer.replace({ type: "tool-call", callId: "test", name: "test", input: {}, status: "running" });
    writer.append("d");
    writer.replace({ type: "notice", level: "info", text: "e" });
    expect(() => writer.append("f")).toThrow('part type "notice" takes replace()');
    writer.close("complete");
    expect(deltas.map(({ kind, offset, delta }) => ({ kind, offset, delta }))).toEqual([
      { kind: "reasoning", offset: 2, delta: "c" },
      { kind: "tool-output", offset: 0, delta: "d" },
    ]);
  });

  test("structured interaction parts persist and publish their complete payload", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    const created = await view.messages.create({
      sessionId: session.id,
      role: "assistant",
      status: "streaming",
      parts: [],
    });
    if (isCancelled(created)) throw new Error("cancelled");
    const data: PartData[] = [
      {
        type: "interaction-request",
        interactionId: "answered",
        request: { kind: "input", title: "Choose runner", inputSchema: { type: "object" } },
      },
      {
        type: "interaction-response",
        interactionId: "answered",
        response: { type: "values", values: { runner: "test" } },
        resolvedByPrincipalId: "operator",
      },
      { type: "interaction-expired", interactionId: "unanswered" },
    ];
    const completed: Part[] = [];
    bus.forPlugin("valet-watch").onSignal("part.update", ({ part }) => {
      const snapshot = part as Part;
      if (snapshot.status === "complete") completed.push(snapshot);
    });
    for (const part of data) view.messages.openPart(created.message.id, part).close("complete");
    const persisted = view.messages.list(session.id)[0]?.parts;
    expect(persisted).toEqual(completed);
    expect(persisted?.map((part) => part.data)).toEqual(data);
    expect(persisted?.map((part) => part.type)).toEqual(data.map((part) => part.type));
  });

  test("part.update carries the full part on replace and close", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    const created = await view.messages.create({
      sessionId: session.id,
      role: "assistant",
      status: "streaming",
      parts: [],
    });
    if (isCancelled(created)) throw new Error("cancelled");
    const seen: Part[] = [];
    bus.forPlugin("valet-ui").onSignal("part.update", (payload) => {
      seen.push(payload.part as Part);
    });
    const writer = view.messages.openPart(created.message.id, { type: "text", text: "" });
    writer.replace({ type: "text", text: "x" });
    writer.close("complete", { type: "text", text: "x" });
    expect(seen).toHaveLength(3);
    for (const part of seen) {
      expect(part.id).toBe(writer.partId);
      expect(part.messageId).toBe(created.message.id);
      expect(part.idx).toBe(0);
      expect(typeof part.createdAt).toBe("number");
      expect(typeof part.updatedAt).toBe("number");
      expect(part.type).toBe("text");
    }
    expect(seen[1]?.status).toBe("streaming");
    expect(seen[2]?.status).toBe("complete");
    expect(seen[0]?.createdAt).toBe(seen[2]?.createdAt);
  });

  test("replace and close persist part.type", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    const created = await view.messages.create({
      sessionId: session.id,
      role: "assistant",
      status: "streaming",
      parts: [],
    });
    if (isCancelled(created)) throw new Error("cancelled");
    const writer = view.messages.openPart(created.message.id, { type: "text", text: "a" });
    writer.replace({ type: "reasoning", text: "b" });
    expect(partRow(writer.partId)).toMatchObject({
      type: "reasoning",
      status: "streaming",
      data: { type: "reasoning", text: "b" },
    });
    writer.close("complete", { type: "notice", level: "info", text: "c" });
    expect(partRow(writer.partId)).toMatchObject({
      type: "notice",
      status: "complete",
      data: { type: "notice", level: "info", text: "c" },
    });
    expect(view.messages.list(session.id)[0]?.parts[0]?.type).toBe("notice");
  });

  test("a streaming part is checkpointed 500ms after the first append", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    const created = await view.messages.create({
      sessionId: session.id,
      role: "assistant",
      status: "streaming",
      parts: [],
    });
    if (isCancelled(created)) throw new Error("cancelled");
    const writer = view.messages.openPart(created.message.id, { type: "text", text: "" });
    writer.append("ab");
    writer.append("cd");
    await delay(100);
    expect(partRow(writer.partId).data).toEqual({ type: "text", text: "" });
    await delay(550);
    expect(partRow(writer.partId).data).toEqual({ type: "text", text: "abcd" });
    writer.close("complete");
  });

  test("a checkpoint timer does not throw after the store closes", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    const created = await view.messages.create({
      sessionId: session.id,
      role: "assistant",
      status: "streaming",
      parts: [],
    });
    if (isCancelled(created)) throw new Error("cancelled");
    const writer = view.messages.openPart(created.message.id, { type: "text", text: "" });
    writer.append("hello");
    store.close();
    await delay(700);
    expect(writer.partId).toStartWith("prt_");
  });
});

describe("run ids and recovery", () => {
  test("rejects a run from another session and delete clears leftover run ids", async () => {
    const project = await makeProject();
    const home = await makeSession(project.id);
    const other = await makeSession(project.id);
    const run = view.runs.create({ sessionId: home.id, role: "owner" });
    await expect(
      view.messages.create({ sessionId: other.id, role: "user", runId: run.id, parts: [] }),
    ).rejects.toThrow(/^unknown run/);
    await expect(
      view.messages.create({ sessionId: home.id, role: "user", runId: "run_missing", parts: [] }),
    ).rejects.toThrow(/^unknown run/);

    const kept = await view.messages.create({
      sessionId: other.id,
      role: "user",
      parts: [{ type: "text", text: "stay" }],
    });
    if (isCancelled(kept)) throw new Error("cancelled");
    store.db.query("UPDATE messages SET run_id = ? WHERE id = ?").run(run.id, kept.message.id);
    const same = await view.messages.create({
      sessionId: home.id,
      role: "user",
      runId: run.id,
      parts: [],
    });
    if (isCancelled(same)) throw new Error("cancelled");
    expect(same.message.runId).toBe(run.id);

    await view.sessions.delete(home.id);
    expect(view.sessions.get(home.id)).toBeUndefined();
    expect(view.runs.get(run.id)).toBeUndefined();
    const left = view.messages.list(other.id)[0];
    expect(left?.message.runId).toBeNull();
    expect(left?.parts[0]?.data).toEqual({ type: "text", text: "stay" });
  });

  test("findInterruptedRuns cancels streaming tool-call data status", async () => {
    const project = await makeProject();
    const session = await makeSession(project.id);
    const running = view.runs.create({ sessionId: session.id, role: "owner" });
    view.runs.update(running.id, { status: "running" });
    const streaming = await view.messages.create({
      sessionId: session.id,
      role: "assistant",
      status: "streaming",
      parts: [
        { type: "tool-call", callId: "run", name: "exec", input: {}, status: "running" },
        { type: "tool-call", callId: "pend", name: "exec", input: {}, status: "pending" },
        { type: "tool-call", callId: "done", name: "exec", input: {}, status: "done" },
        { type: "text", text: "partial" },
      ],
    });
    if (isCancelled(streaming)) throw new Error("cancelled");
    const finished = await view.messages.create({
      sessionId: session.id,
      role: "assistant",
      parts: [{ type: "tool-call", callId: "kept", name: "exec", input: {}, status: "done" }],
    });
    if (isCancelled(finished)) throw new Error("cancelled");

    const interrupted = store.findInterruptedRuns();
    expect(interrupted.map((run) => run.id)).toEqual([running.id]);
    const rows = view.messages.list(session.id);
    const streamingParts = rows[0]?.parts ?? [];
    expect(streamingParts.map((part) => part.status)).toEqual([
      "interrupted",
      "interrupted",
      "interrupted",
      "interrupted",
    ]);
    expect(streamingParts.map((part) => part.data)).toEqual([
      { type: "tool-call", callId: "run", name: "exec", input: {}, status: "cancelled" },
      { type: "tool-call", callId: "pend", name: "exec", input: {}, status: "cancelled" },
      { type: "tool-call", callId: "done", name: "exec", input: {}, status: "done" },
      { type: "text", text: "partial" },
    ]);
    expect(rows[0]?.message.status).toBe("interrupted");
    expect(rows[1]?.parts[0]?.data).toEqual({
      type: "tool-call",
      callId: "kept",
      name: "exec",
      input: {},
      status: "done",
    });
    expect(rows[1]?.parts[0]?.status).toBe("complete");
  });
});
