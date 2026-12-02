// spec-gap: interaction types are part of agent@1 and inference@1 in specs/agent-scope.md, not yet in docs/ARCHITECTURE.md.

export type AgentInteractionKind = "permission" | "question" | "input";

export interface AgentInteractionOption {
  id: string;
  label: string;
  tone?: "allow" | "deny" | "neutral";
  persistence?: "once" | "session" | "always";
}

export interface AgentInteractionRequest {
  kind: AgentInteractionKind;
  title: string;
  /** Async questions remain answerable after the originating run ends. */
  delivery?: "async";
  /** Plain-text or markdown description any client can render without knowing the provider. Required when detail is present. */
  summary?: string;
  callId?: string;
  /** Provider or tool detail in structured form: command, diff, permission list, question, or reason. */
  detail?: unknown;
  options?: AgentInteractionOption[];
  inputSchema?: Record<string, unknown>;
}

export type AgentInteractionResponse =
  | { type: "option"; optionId: string }
  | { type: "text"; text: string }
  | { type: "values"; values: Record<string, unknown> };

export interface AgentInteraction extends AgentInteractionRequest {
  id: string;
  sessionId: string;
  runId: string;
  status: "pending" | "resolved" | "expired";
  createdAt: number;
  resolvedAt?: number;
  resolvedByPrincipalId?: string;
  resolution?: AgentInteractionResponse;
}
