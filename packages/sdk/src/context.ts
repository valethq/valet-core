import type { ModelInfo, ModelMessage } from "./inference";
import type { Role } from "./tools";

export interface PersonaFile {
  path: string;
  role: "agents" | "user" | "memory" | "soul" | "identity" | "daily" | "other";
  content: string;
}

export interface BuiltContext {
  system: string;
  messages: ModelMessage[];
  estimatedTokens: number;
  files: PersonaFile[];
}

export interface SkillCatalogQuery {
  sessionId: string;
  projectId: string;
  role: Role;
}

export interface CatalogSkill {
  /** Absolute directory containing SKILL.md and its bundled files. */
  dir: string;
  /** Public skill name, including any alias used for name collisions. */
  name: string;
  description?: string;
  minRole?: Role;
  revision: string;
  /** Harness providers that already discover this skill natively for this query. */
  nativeProviders?: readonly string[];
}

export interface SkillCatalogProvider {
  list(query: SkillCatalogQuery): Promise<readonly CatalogSkill[]>;
}

export interface SkillSummary {
  name: string;
  description: string;
  revision: string;
}

/** The `context@1` scope: persona files, prompt building and compaction state for a session. */
export interface ContextManager {
  /** model-kind: full prompt within budget (persona files, compaction summary, recent history). */
  build(req: { sessionId: string; runId: string; model: ModelInfo; role: Role }): Promise<BuiltContext>;
  /** agent-kind: persona/memory preamble for a new or reseeded remote session. */
  preamble(req: {
    sessionId: string;
    role: Role;
    model?: { id: string; contextWindow?: number };
  }): Promise<string>;
  /** Catalog snapshot and optional initial preamble for a harness turn. */
  agentContext?(req: {
    sessionId: string;
    runId: string;
    providerId: string;
    role: Role;
    initial: boolean;
    model?: { id: string; contextWindow?: number };
  }): Promise<{ preamble?: string; skills: SkillSummary[] }>;
  shouldCompact(req: {
    sessionId: string;
    model: ModelInfo;
    lastUsage: { inputTokens?: number; contextTokens?: number };
  }): Promise<boolean>;
  /** Opens a compaction part in the chat (status in_progress), in the same session, never a new one. */
  compactionStart(req: { sessionId: string; by: string }): Promise<{ compactionId: string }>;
  /** Closes the compaction part that compactionStart opened. A summary only counts when completed. */
  compactionEnd(req: {
    sessionId: string;
    compactionId: string;
    status: "completed" | "failed" | "cancelled";
    summary?: string;
    error?: string;
  }): Promise<void>;
  /**
   * valet compacts the chat: opens a part, summarizes everything since the last valet summary with
   * `summarize`, then closes the part. The summary replaces older turns in valet's history.
   */
  compact(req: {
    sessionId: string;
    reason: "auto" | "manual";
    summarize(transcript: string): Promise<string>;
  }): Promise<void>;
}
