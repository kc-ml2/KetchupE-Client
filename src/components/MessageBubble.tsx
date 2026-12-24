import { useDeferredValue } from "react";
import { formatWon } from "../formatWon";
import character from "../images/main.png";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatMessage } from "../types";

const Avatar = ({ role }: { role: ChatMessage["role"] }) => {
  if (role === "user") return null;
  if (role === "system") {
    return (
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-red-100 text-xs font-semibold text-red-600">
        !
      </div>
    );
  }
  return (
    <img
      src={character}
      alt=""
      className="h-8 w-8 shrink-0 rounded-full object-cover"
    />
  );
};

export const MessageBubble = ({ message }: { message: ChatMessage }) => {
  const isUser = message.role === "user";
  const isSystem = message.role === "system";

  return (
    <div className={`flex gap-3 ${isUser ? "flex-row-reverse" : "flex-row"}`}>
      <Avatar role={message.role} />
      <div
        className={`min-w-0 max-w-[80%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
          isUser
            ? "rounded-br-md bg-primary text-white whitespace-pre-wrap"
            : isSystem
              ? "rounded-bl-md bg-red-50 text-red-700 whitespace-pre-wrap"
              : "rounded-bl-md bg-[#F4F4F5] text-text"
        }`}
      >
        {isUser || isSystem ? (
          isUser ? message.content : formatWon(message.content)
        ) : (
          <div className="markdown">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{formatWon(message.content)}</ReactMarkdown>
          </div>
        )}
      </div>
    </div>
  );
};

export const StreamingBubble = ({ id, text }: { id: string; text: string }) => {
  const deferredText = useDeferredValue(text);

  return (
    <div className="flex gap-3" data-response-id={id}>
      <Avatar role="assistant" />
      <div className="response-pending min-w-0 max-w-[80%] rounded-2xl rounded-bl-md bg-[#F4F4F5] px-4 py-2.5 text-sm leading-relaxed text-text" aria-busy="true">
        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-primary">
          <span className="pending-dot h-1.5 w-1.5 rounded-full bg-primary" />
          <span>답변을 쓰고 있어요</span>
        </div>
        <div className="markdown markdown-streaming">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{formatWon(deferredText)}</ReactMarkdown>
        </div>
      </div>
    </div>
  );
};

export const ThinkingBubble = ({ label }: { label: string }) => (
  <div className="flex gap-3" role="status">
    <Avatar role="assistant" />
    <div className="response-pending flex items-center gap-2.5 rounded-2xl rounded-bl-md bg-[#F4F4F5] px-4 py-3" aria-busy="true">
      <div className="flex items-center gap-1.5">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="thinking-dot h-1.5 w-1.5 animate-bounce rounded-full bg-primary/70"
            style={{ animationDelay: `${i * 120}ms` }}
          />
        ))}
      </div>
      <span className="text-xs text-subtext">{label}</span>
    </div>
  </div>
);