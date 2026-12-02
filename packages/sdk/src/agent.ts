// spec-gap: agent@1 is specified in specs/agent-scope.md but not yet in docs/ARCHITECTURE.md.

import type { Caller } from "./events";
import type { ModelInfo, ModelRef } from "./inference";
import type { AgentInteraction, AgentInteractionResponse } from "./interaction";
import type { MessageDelivery, Session } from "./store";

/** The authenticated actor a consuming plugin delegates to the agent runtime, without the consumer's plugin id. */
export type AgentSubject = Omit<Caller, "plugin"> & {
  readonly actor: NonNullable<Caller["actor"]>;
};

export interface AgentCall {
  /** The authenticated subject behind the call. Required because scope calls do not carry one. */
  subject: AgentSubject;
}

export type AgentOperationErrorCode =
  | "not_found"
  | "busy"
  | "unsupported"
  | "bad_request"
  | "conflict"
  | "failed";

/** An expected operational failure across the agent scope boundary. */
export class AgentOperationError extends Error {
  constructor(
    readonly code: AgentOperationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AgentOperationError";
  }
}

export interface AgentPendingInput {
  /** Timeline input id. During the message-to-node migration this is a message id. */
  inputId: string;
  delivery: MessageDelivery;
}

export interface AgentSessionState {
  activeRunId?: string;
  compacting: boolean;
  pendingInputs: AgentPendingInput[];
  pendingInteractions: AgentInteraction[];
  /** The ref the runtime will try first for the next run: session selection, then defaults. Not a promise that it resolves; custom models may be unverifiable until attempted. */
  model: ModelRef;
  usage?: Record<string, number>;
}

export interface AgentCancelResult {
  cancelledRunId?: string;
  droppedInputIds: string[];
  expiredInteractionIds: string[];
}

/** One inference provider's contribution to the merged catalog, with runtime overrides (hidden, renamed, custom entries) already applied. */
export interface AgentProviderModels {
  provider: string;
  label: string;
  icon?: string;
  models: ModelInfo[];
  error?: string;
}

export interface AgentForkOptions extends AgentCall {
  /** Inclusive cutoff in the source timeline. During the message-to-node migration this is a message id. */
  at?: string;
  /** Defaults to the source session's project. */
  projectId?: string;
  title?: string;
}

export interface AgentCompactOptions extends AgentCall {
  /** Extra user instructions for this compaction. */
  instructions?: string;
}

export interface AgentRuntime {
  /** Runtime state core cannot know by itself: queue, compaction, active interaction and resolved model state. */
  state(sessionId: string, opts: AgentCall): Promise<AgentSessionState | undefined>;

  /** Stop this session's agent work: active run, pending input, and pending interactions. */
  cancel(sessionId: string, opts: AgentCall): Promise<AgentCancelResult>;

  /** Copy history through a cutoff into a new, inert session. */
  fork(sessionId: string, opts: AgentForkOptions): Promise<Session>;

  /** Change the session's project association while preserving the session id. */
  move(sessionId: string, projectId: string, opts: AgentCall): Promise<Session>;

  /** Compact with the session's resolved model and provider. Settles only after completion or failure. */
  compact(sessionId: string, opts: AgentCompactOptions): Promise<void>;

  /** The runtime's effective model catalog: every inference provider's raw list after runtime overrides. */
  models(opts: AgentCall): Promise<AgentProviderModels[]>;

  /** Resolve a pending permission, question or input request. */
  respond(
    sessionId: string,
    interactionId: string,
    response: AgentInteractionResponse,
    opts: AgentCall,
  ): Promise<void>;
}
