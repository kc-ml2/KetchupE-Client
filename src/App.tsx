import { Fragment, useLayoutEffect, useRef, useState } from "react";
import character from "./images/main.png";
import { ActivityPanel } from "./components/ActivityPanel";
import { Composer } from "./components/Composer";
import { MessageBubble, StreamingBubble, ThinkingBubble } from "./components/MessageBubble";
import { WorkflowQuestionCard } from "./components/WorkflowQuestionCard";
import { useChat } from "./hooks/useChat";

const StatusDot = ({ busy, error }: { busy: boolean; error: string | null }) => (
  <div className="flex items-center gap-1.5 text-[11px] text-subtext">
    <span className={`h-1.5 w-1.5 rounded-full ${error ? "bg-red-500" : busy ? "animate-pulse bg-amber-400" : "bg-emerald-500"}`} />
    <span>{error ? "오류" : busy ? "응답 중" : "준비됨"}</span>
  </div>
);

const EmptyState = () => (
  <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
    <img src={character} alt="" className="h-20 w-20 rounded-2xl opacity-80" />
    <div>
      <p className="text-base font-semibold text-text">케찹이</p>
      <p className="mt-1 text-sm text-subtext">무엇이든 물어보세요.</p>
    </div>
  </div>
);

const App = () => {
  const { messages, streaming, activities, phase, isBusy, error, send } = useChat();
  const scrollRef = useRef<HTMLElement>(null);
  const followRef = useRef(true);
  const contentRef = useRef<HTMLDivElement>(null);
  const [showLatest, setShowLatest] = useState(false);

  const jumpToLatest = () => {
    followRef.current = true;
    setShowLatest(false);
    const viewport = scrollRef.current;
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  };

  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;

    // Cards and Markdown can grow after render; the composer can resize the viewport.
    const observer = new ResizeObserver(() => {
      if (followRef.current) viewport.scrollTop = viewport.scrollHeight;
      else if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2) {
        followRef.current = true;
        setShowLatest(false);
      }
    });
    observer.observe(viewport);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const lastUserIndex = messages.findLastIndex((message) => message.role === "user");
  const isEmpty = messages.length === 0 && !streaming && !isBusy;
  const waitingLabel = activities.length > 0
    ? "도구 결과를 바탕으로 답변을 준비하고 있어요"
    : "생각하고 있어요";

  return (
    <div className="flex h-full flex-col bg-white">
      <header className="flex shrink-0 items-center border-b border-lightgray px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <img src={character} alt="" className="h-7 w-7 rounded-lg" />
          <div className="leading-tight">
            <h1 className="text-sm font-semibold text-text">케찹이</h1>
            <StatusDot busy={isBusy} error={error} />
          </div>
        </div>
      </header>

      <main
        ref={scrollRef}
        className="relative min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
        onScroll={({ currentTarget: el }) => {
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
          followRef.current = atBottom;
          setShowLatest(!atBottom);
        }}
      >
        <div ref={contentRef} className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-5 px-4 py-6">
          {isEmpty && <EmptyState />}
          {messages.map((message, index) => (
            <Fragment key={message.id}>
              <MessageBubble message={message} />
              {message.history ? <ActivityPanel items={message.history} history /> : isBusy && index === lastUserIndex && (
                <>
                  <ActivityPanel items={activities} />
                  <WorkflowQuestionCard items={activities} />
                </>
              )}
            </Fragment>
          ))}
          {streaming && phase !== "tools" && <StreamingBubble key={streaming.id} id={streaming.id} text={streaming.text} />}
          {isBusy && !streaming && phase !== "tools" && <ThinkingBubble label={waitingLabel} />}
        </div>
      </main>

      <footer className="relative shrink-0 border-t border-lightgray bg-white px-4 pb-3 pt-3">
        {showLatest && (
          <button
            type="button"
            onClick={jumpToLatest}
            className="absolute bottom-full left-1/2 mb-3 -translate-x-1/2 rounded-full border border-lightgray bg-white px-3 py-1.5 text-xs font-medium text-primary shadow-sm hover:bg-blue-50"
          >
            최신 메시지로 ↓
          </button>
        )}
        <Composer busy={isBusy} onSend={(text) => { jumpToLatest(); void send(text); }} />
      </footer>
    </div>
  );
};

export default App;
