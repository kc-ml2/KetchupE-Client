export type ToolStatus = "pending" | "running" | "sleeping" | "waiting" | "done" | "error";

export type ToolActivity = {
  id: string;
  name: string;
  status: ToolStatus;
  taskId?: number;
  details?: unknown;
  arguments?: Record<string, unknown>;
  output?: string;
};

export type RunPhase = "thinking" | "tools" | "answering" | "idle";

export type ActivityEvent = { type: "activities"; items: ToolActivity[]; phase: RunPhase; busy: boolean };

export type StreamEvent =
  | { type: "snapshot"; messages: ChatMessage[]; running: boolean; activity?: ActivityEvent; partial: string }
  | { type: "partial"; text: string }
  | ActivityEvent
  | { type: "reset" }
  | { type: "idle" }
  | { type: "failure"; reason: string; detail: string | null };

export type SubmitResult = {
  history?: ToolActivity[];
  ok: boolean;
  answer?: string;
  error?: string;
};

export type WorkflowResponseInput = {
  callId: string;
  taskId: number;
  signalKey: string;
  code: string;
  values: Record<string, unknown>;
};

export type WorkflowResponseResult = {
  ok: boolean;
  result?: string;
  error?: string;
};

export type AgentAPI = {
  submit: (input: string) => Promise<SubmitResult>;
  readonly web?: boolean;
  respondWorkflow: (input: WorkflowResponseInput) => Promise<WorkflowResponseResult>;
  onStream: (listener: (event: StreamEvent) => void) => () => void;
};

declare global {
  interface Window {
    agentAPI: AgentAPI;
  }
}

export type ChatRole = "user" | "assistant" | "system";

export type ChatMessage = {
  id: string;
  role: ChatRole;
  content: string;
  timestamp: number;
  pending?: boolean;
  history?: ToolActivity[];
};
