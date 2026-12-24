import type { ApprovalPage } from "../workflows/approval/contracts.js";

export class CdpError extends Error {
  constructor(readonly method: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CdpError";
  }
}

type PendingCall = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

type CdpTarget = {
  id: string;
  type: string;
  url: string;
  title?: string;
  webSocketDebuggerUrl?: string;
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function normalizeCdpOrigin(cdpUrl: string): URL {
  const parsed = new URL(cdpUrl);
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    !LOOPBACK_HOSTS.has(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== "/" && parsed.pathname !== "")
  ) {
    throw new CdpError("connect", "CDP 주소는 자격증명·경로가 없는 로컬 HTTP(S) 주소여야 합니다.");
  }
  return new URL(parsed.origin);
}

function validateDebuggerWsUrl(wsUrl: string): string {
  const parsed = new URL(wsUrl);
  if (
    !["ws:", "wss:"].includes(parsed.protocol) ||
    !LOOPBACK_HOSTS.has(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new CdpError("connect", "CDP WebSocket 주소가 올바르지 않습니다.");
  }
  return parsed.toString();
}

async function fetchJson<T>(url: URL): Promise<T> {
  const response = await fetch(url, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new CdpError("http", `CDP HTTP ${response.status}`);
  return await response.json() as T;
}

async function listPageTargets(cdpOrigin: URL): Promise<CdpTarget[]> {
  const targets = await fetchJson<CdpTarget[]>(new URL("/json/list", cdpOrigin));
  return Array.isArray(targets)
    ? targets.filter((target) => target.type === "page" && typeof target.webSocketDebuggerUrl === "string")
    : [];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CdpConnection {
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private closed = false;

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      const data = (event as { data?: unknown }).data;
      let message: unknown;
      try {
        message = typeof data === "string" ? JSON.parse(data) : undefined;
      } catch {
        return;
      }
      if (!message || typeof message !== "object") return;
      const payload = message as {
        id?: unknown;
        result?: unknown;
        error?: { message?: unknown; code?: unknown };
      };
      if (typeof payload.id !== "number") return;
      const call = this.pending.get(payload.id);
      if (!call) return;
      this.pending.delete(payload.id);
      if (payload.error) {
        const reason = typeof payload.error.message === "string" ? payload.error.message : "CDP 요청 실패";
        call.reject(new CdpError("cdp", reason));
      } else {
        call.resolve(payload.result);
      }
    });
    socket.addEventListener("close", () => {
      this.closed = true;
      this.rejectAll(new CdpError("connect", "CDP 연결이 종료되었습니다."));
    });
    socket.addEventListener("error", () => {
      if (!this.closed) this.rejectAll(new CdpError("connect", "CDP 연결 오류가 발생했습니다."));
    });
  }

  static async connect(wsUrl: string, timeoutMs = 10_000): Promise<CdpConnection> {
    const url = validateDebuggerWsUrl(wsUrl);
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new CdpError("connect", "CDP 연결 시간이 초과되었습니다."));
      }, timeoutMs);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new CdpError("connect", "CDP에 연결하지 못했습니다."));
      }, { once: true });
    });
    return new CdpConnection(socket);
  }

  send<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<T> {
    if (this.closed) return Promise.reject(new CdpError(method, "CDP 연결이 종료되었습니다."));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CdpError(method, `CDP 응답 시간이 초과되었습니다: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new CdpError(method, "CDP 요청을 전송하지 못했습니다.", { cause: error }));
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.close();
    } catch {
      // already closing
    }
    this.rejectAll(new CdpError("close", "CDP 연결을 닫았습니다."));
  }

  private rejectAll(error: Error): void {
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
  }
}

type EvaluateResult = {
  result?: { value?: unknown; description?: string };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
};

/** CDP-backed page wrapper implementing the minimal ApprovalPage surface. */
export class GroupwareCdpPage implements ApprovalPage {
  private constructor(
    private readonly connection: CdpConnection,
    private readonly baseOrigin: string,
  ) {}

  static async attach(cdpUrl: string, baseUrl: string): Promise<GroupwareCdpPage> {
    const cdpOrigin = normalizeCdpOrigin(cdpUrl);
    const base = new URL(baseUrl);
    const baseOrigin = base.origin;
    let targets = await listPageTargets(cdpOrigin);
    let target: CdpTarget | undefined = targets.find((candidate) => {
      try {
        return new URL(candidate.url).origin === baseOrigin;
      } catch {
        return false;
      }
    }) ?? targets[0];

    if (!target) {
      const version = await fetchJson<{ webSocketDebuggerUrl?: string }>(new URL("/json/version", cdpOrigin));
      if (!version.webSocketDebuggerUrl) throw new CdpError("attach", "Edge 디버깅 주소를 찾을 수 없습니다.");
      const browser = await CdpConnection.connect(version.webSocketDebuggerUrl);
      try {
        const created = await browser.send<{ targetId: string }>("Target.createTarget", { url: baseOrigin });
        for (let attempt = 0; attempt < 20 && !target; attempt++) {
          targets = await listPageTargets(cdpOrigin);
          target = targets.find((candidate) => candidate.id === created.targetId);
          if (!target) await delay(150);
        }
      } finally {
        browser.close();
      }
    }

    if (!target?.webSocketDebuggerUrl) throw new CdpError("attach", "제어할 Edge 페이지를 찾지 못했습니다.");
    const connection = await CdpConnection.connect(target.webSocketDebuggerUrl);
    const page = new GroupwareCdpPage(connection, baseOrigin);
    await connection.send("Page.enable");
    await connection.send("Runtime.enable");
    await connection.send("DOM.enable");
    return page;
  }

  async currentUrl(): Promise<string> {
    return await this.evaluate<string>("location.href");
  }

  async navigate(url: string): Promise<void> {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.origin !== this.baseOrigin || parsed.username || parsed.password) {
      throw new CdpError("Page.navigate", "허용되지 않은 그룹웨어 주소입니다.");
    }
    await this.connection.send("Page.navigate", { url: parsed.toString() });
    await this.waitFor('document.readyState === "complete"', 15_000);
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    const response = await this.connection.send<EvaluateResult>("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (response.exceptionDetails) {
      const message = response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text ?? "페이지 스크립트 실행 실패";
      throw new CdpError("Runtime.evaluate", message.slice(0, 1_000));
    }
    return response.result?.value as T;
  }

  async click(selector: string): Promise<void> {
    if (!selector.trim()) throw new CdpError("click", "선택자가 비어 있습니다.");
    await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error("요소를 찾을 수 없습니다: " + ${JSON.stringify(selector)});
      el.scrollIntoView({ block: "center", inline: "center" });
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      return true;
    })()`);
  }

  async fill(selector: string, value: string): Promise<void> {
    if (!selector.trim()) throw new CdpError("fill", "선택자가 비어 있습니다.");
    await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error("요소를 찾을 수 없습니다: " + ${JSON.stringify(selector)});
      el.focus();
      if (el.isContentEditable) {
        el.textContent = ${JSON.stringify(value)};
      } else {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(el, ${JSON.stringify(value)});
        else el.value = ${JSON.stringify(value)};
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`);
  }

  async setFiles(selector: string, paths: readonly string[]): Promise<void> {
    if (!selector.trim()) throw new CdpError("setFiles", "선택자가 비어 있습니다.");
    if (!paths.length) throw new CdpError("setFiles", "첨부 파일 경로가 비어 있습니다.");
    if (paths.some((file) => !file.trim() || file.includes("\0"))) throw new CdpError("setFiles", "첨부 파일 경로가 올바르지 않습니다.");
    const document = await this.connection.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 });
    const found = await this.connection.send<{ nodeId: number }>("DOM.querySelector", {
      nodeId: document.root.nodeId,
      selector,
    });
    if (!found.nodeId) throw new CdpError("setFiles", `파일 입력 요소를 찾을 수 없습니다: ${selector}`);
    await this.connection.send("DOM.setFileInputFiles", { files: [...paths], nodeId: found.nodeId });
  }

  async waitFor(expression: string, timeoutMs = 10_000): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        if (await this.evaluate<boolean>(`Boolean(${expression})`)) return;
      } catch {
        // Navigation can destroy the execution context between polls.
      }
      await delay(150);
    }
    throw new CdpError("waitFor", `페이지 조건 대기 시간이 초과되었습니다: ${expression.slice(0, 120)}`);
  }

  close(): void {
    this.connection.close();
  }
}
