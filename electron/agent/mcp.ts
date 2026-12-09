import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  InsufficientScopeError,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/client";
import { AgentError } from "./contracts.ts";

/** Bound untrusted MCP results and omit credentials and capability URLs. */
export function sanitizeMcpResult(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[nested data omitted]";
  if (typeof value === "string") return value.replace(/https?:\/\/\S+/giu, "[URL omitted]").slice(0, 800);
  if (Array.isArray(value)) {
    const items = value.slice(0, 20).map((item) => sanitizeMcpResult(item, depth + 1));
    return value.length > 20 ? [...items, { omitted_items: value.length - 20 }] : items;
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !/(?:url|token|secret|authorization|api[_-]?key)/iu.test(key))
    .map(([key, nested]) => [key, sanitizeMcpResult(nested, depth + 1)]));
}

export type McpServerConfig = {
  id: string;
  endpoint: URL;
  clientName: string;
  clientVersion: string;
  token?: () => Promise<string>;
  allowedTools?: readonly string[];
};

/** One isolated MCP client per server. Transport/session details stay here; server semantics stay in adapters such as MARU. */
export class McpConnection {
  private client: Client | undefined;
  private transport: StreamableHTTPClientTransport | undefined;
  private connecting: Promise<Client> | undefined;
  private tools = new Map<string, Tool>();

  constructor(private readonly config: McpServerConfig) {}

  get id(): string { return this.config.id; }

  async listTools(signal: AbortSignal): Promise<Tool[]> {
    await this.connect(signal);
    return [...this.tools.values()].filter((tool) => !this.config.allowedTools || this.config.allowedTools.includes(tool.name));
  }

  async callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult> {
    if (this.config.allowedTools && !this.config.allowedTools.includes(name)) {
      throw new AgentError("TOOL_UNAVAILABLE", `${this.config.id} tool is not allowed: ${name}`);
    }
    try {
      const client = await this.connect(signal);
      const tool = this.tools.get(name);
      if (!tool) throw new AgentError("TOOL_UNAVAILABLE", `${this.config.id} does not provide tool: ${name}`);
      return await client.callTool({ name, arguments: args }, { signal, toolDefinition: tool });
    } catch (error) {
      if (signal.aborted) throw new AgentError("CANCELLED", "cancelled");
      if (error instanceof AgentError) throw error;
      await this.reset();
      if (error instanceof UnauthorizedError) throw new AgentError("TOOL_UNAVAILABLE", `${this.config.id} API key가 거부되었습니다. services.config.yaml에서 다시 확인해 주세요.`);
      if (error instanceof InsufficientScopeError) throw new AgentError("TOOL_UNAVAILABLE", `${this.config.id} 접근 권한이 없습니다. 운영자에게 확인해 주세요.`);
      throw new AgentError("TOOL_UNAVAILABLE", `${this.config.id} ${name} call failed`);
    }
  }

  async close(): Promise<void> {
    await this.reset();
  }

  private async connect(signal: AbortSignal): Promise<Client> {
    if (this.client) return this.client;
    if (this.connecting) return this.connecting;
    this.connecting = this.open(signal);
    try {
      this.client = await this.connecting;
      return this.client;
    } finally {
      this.connecting = undefined;
    }
  }

  private async open(signal: AbortSignal): Promise<Client> {
    const client = new Client({ name: this.config.clientName, version: this.config.clientVersion });
    const transport = new StreamableHTTPClientTransport(this.config.endpoint, {
      ...(this.config.token ? { authProvider: { token: this.config.token } } : {}),
    });
    try {
      await client.connect(transport, { signal });
      const tools = new Map<string, Tool>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const listed = await client.listTools(cursor ? { cursor } : undefined, { signal, cacheMode: "refresh" });
        for (const tool of listed.tools) tools.set(tool.name, tool);
        cursor = listed.nextCursor;
        if (cursor && cursors.has(cursor)) throw new AgentError("TOOL_UNAVAILABLE", "MCP returned a repeated tool cursor");
        if (cursor) cursors.add(cursor);
      } while (cursor);
      this.tools = tools;
      this.transport = transport;
      return client;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  }

  private async reset(): Promise<void> {
    const client = this.client;
    const transport = this.transport;
    this.client = undefined;
    this.transport = undefined;
    this.tools.clear();
    await transport?.terminateSession().catch(() => undefined);
    await client?.close().catch(() => undefined);
  }
}
