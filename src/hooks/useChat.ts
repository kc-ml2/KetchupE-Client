import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatMessage, RunPhase, StreamEvent, ToolActivity } from "../types";

const newId = () => crypto.randomUUID();

type StreamingMessage = { id: string; text: string };

export function useChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState<StreamingMessage | null>(null);
  const [activities, setActivities] = useState<ToolActivity[]>([]);
  const [phase, setPhase] = useState<RunPhase>("idle");
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const submittingRef = useRef(false);
  const harnessBusyRef = useRef(false);
  const responseIdRef = useRef("live-response");
  const partialRef = useRef("");
  const lastErrorRef = useRef<string | null>(null);

  const syncBusy = useCallback(() => {
    const busy = submittingRef.current || harnessBusyRef.current;
    busyRef.current = busy;
    setIsBusy(busy);
  }, []);

  const pushError = useCallback((detail: string) => {
    setError(detail);
    if (lastErrorRef.current === detail) return;
    lastErrorRef.current = detail;
    setMessages((prev) => [
      ...prev,
      { id: newId(), role: "system", content: `오류: ${detail}`, timestamp: Date.now() },
    ]);
  }, []);

  const preservePartial = useCallback(() => {
    const text = partialRef.current;
    if (text) {
      setMessages((prev) => [
        ...prev,
        {
          id: responseIdRef.current,
          role: "assistant",
          content: text,
          timestamp: Date.now(),
        },
      ]);
    }
    partialRef.current = "";
    setStreaming(null);
  }, []);

  useEffect(() => {
    const unsubscribe = window.agentAPI.onStream((event: StreamEvent) => {
      switch (event.type) {
        case "snapshot":
          setMessages(event.messages);
          setActivities(event.activity?.items ?? []);
          setPhase(event.running ? event.activity?.phase ?? "thinking" : "idle");
          partialRef.current = event.partial;
          setStreaming(event.partial ? { id: responseIdRef.current, text: event.partial } : null);
          harnessBusyRef.current = event.running;
          syncBusy();
          break;
        case "partial":
          if (event.text.trim() === "storages") break;
          partialRef.current = event.text;
          setStreaming({ id: responseIdRef.current, text: event.text });
          break;
        case "activities":
          if (event.phase === "tools") {
            partialRef.current = "";
            setStreaming(null);
          }
          setActivities(event.items);
          setPhase(event.phase);
          harnessBusyRef.current = event.busy;
          syncBusy();
          break;
        case "reset":
          partialRef.current = "";
          setStreaming(null);
          setActivities([]);
          setPhase("thinking");
          break;
        case "idle":
          // Keep the partial visible until submit() supplies the committed answer.
          setPhase("idle");
          harnessBusyRef.current = false;
          syncBusy();
          break;
        case "failure":
          preservePartial();
          setPhase("idle");
          harnessBusyRef.current = false;
          syncBusy();
          pushError(event.detail ?? event.reason);
          break;
      }
    });
    return unsubscribe;
  }, [preservePartial, pushError, syncBusy]);

  const send = useCallback(async (raw: string) => {
    const content = raw.trim();
    if (!content || busyRef.current) return;

    submittingRef.current = true;
    syncBusy();
    responseIdRef.current = newId();
    partialRef.current = "";
    lastErrorRef.current = null;
    setStreaming(null);
    setActivities([]);
    setPhase("thinking");
    setError(null);
    const requestId = newId();
    if (!window.agentAPI.web) setMessages((prev) => [
      ...prev,
      { id: requestId, role: "user", content, timestamp: Date.now() },
    ]);

    try {
      const result = await window.agentAPI.submit(content);
      if (result.ok && window.agentAPI.web) return;
      if (result.history?.length) {
        setMessages(prev => prev.map(message => message.id === requestId
          ? { ...message, history: result.history } : message));
      }
      if (result.ok && result.answer) {
        setMessages((prev) => [
          ...prev,
          {
            id: responseIdRef.current,
            role: "assistant",
            content: result.answer!,
            timestamp: Date.now(),
          },
        ]);
      } else if (result.error) {
        preservePartial();
        pushError(result.error);
      }
    } catch (cause) {
      preservePartial();
      pushError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (!window.agentAPI.web || !harnessBusyRef.current) {
        partialRef.current = "";
        setStreaming(null);
        setPhase("idle");
      }
      submittingRef.current = false;
      syncBusy();
    }
  }, [preservePartial, pushError, syncBusy]);

  return { messages, streaming, activities, phase, isBusy, error, send };
}
