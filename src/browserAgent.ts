import type { AgentAPI, StreamEvent, SubmitResult, WorkflowResponseResult } from "./types";

async function post<T extends SubmitResult | WorkflowResponseResult>(url: string, input: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("브라우저 서버에 연결되지 않았어요. 원격 맥에서 npm run dev:web을 실행하세요.");
  }
  return response.json();
}

export const browserAgent: AgentAPI = {
  web: true,
  submit: input => post<SubmitResult>("/api/submit", input),
  respondWorkflow: input => post<WorkflowResponseResult>("/api/workflow/respond", input),
  onStream(listener) {
    const events = new EventSource("/api/events");
    events.onmessage = event => listener(JSON.parse(event.data) as StreamEvent);
    return () => events.close();
  },
};
