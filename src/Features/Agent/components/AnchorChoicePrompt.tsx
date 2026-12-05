import { LuCheck } from "react-icons/lu";
import ragIcon from "@images/rag.png";
import { AnchorCandidate, AnchorChoiceAction } from "@app-types/CanvasEdit.types";

interface AnchorChoicePromptProps {
  candidates: AnchorCandidate[];
  /** 결정 모델이 추천한 후보 */
  recommendedIds?: string[];
  /** 참고할 파일 올리기. 없으면 버튼을 숨긴다. */
  onUpload?: () => void;
  selectedIds: string[];
  disabled: boolean;
  onToggle: (documentId: string) => void;
  onSubmit: (action: AnchorChoiceAction) => void;
}

// awaiting_anchor_choice interrupt: 참고 문서 후보를 다중 선택하고 resume으로 응답하는 UI
const AnchorChoicePrompt = ({
  candidates,
  recommendedIds = [],
  onUpload,
  selectedIds,
  disabled,
  onToggle,
  onSubmit,
}: AnchorChoicePromptProps) => {
  const hasSelection = selectedIds.length > 0;

  return (
    <div className="flex flex-col mt-4 mb-2 items-start">
      <div className="flex items-start flex-row">
        <img src={ragIcon} alt="Assistant" className="w-7 h-7 object-cover" />
        <div className="px-4 py-3 rounded-2xl leading-tight text-gray-900 dark:text-[#FAFAFA] rounded-br-md mr-12 max-w-[85%] border border-[#E4E4E7] dark:border-[#27272A]">
          {/* 무엇을 찾았고 어떻게 답하면 되는지는 바로 위 응답 메시지가 말한다. 카드는 선택지만 보여 준다. */}
          {candidates.length > 0 && (
            <p className="text-sm mb-3">참고할 문서 (여러 개 선택 가능)</p>
          )}

          {/* 후보 문서 목록 (다중 선택 토글) */}
          <div className={`flex flex-col gap-1.5 ${candidates.length ? "mb-3" : ""}`}>
            {candidates.map((candidate, index) => {
              const isSelected = selectedIds.includes(candidate.document_id);
              const isRecommended = recommendedIds.includes(candidate.document_id);
              return (
                <button
                  key={candidate.document_id}
                  type="button"
                  disabled={disabled}
                  onClick={() => onToggle(candidate.document_id)}
                  title={candidate.document_id}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-left transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                    isSelected
                      ? "border border-[#0066FF] bg-[#0066FF]/5 text-[#0066FF] font-medium"
                      : "border border-[#D4D4D8] dark:border-[#3F3F46] text-[#18181B] dark:text-[#FAFAFA] hover:border-[#0066FF]"
                  }`}
                >
                  <span
                    className={`flex items-center justify-center w-4 h-4 flex-shrink-0 rounded border ${
                      isSelected
                        ? "border-[#0066FF] bg-[#0066FF]"
                        : "border-[#A1A1AA]"
                    }`}
                  >
                    {isSelected && <LuCheck className="w-3 h-3 text-white" />}
                  </span>
                  <span className="shrink-0 text-xs text-[#71717A]">{index + 1}.</span>
                  <span className="break-all">{candidate.name}</span>
                  {candidate.source === "upload" && (
                    <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium bg-[#F4F4F5] text-[#52525B] dark:bg-[#27272A] dark:text-[#A1A1AA]">올린 파일</span>
                  )}
                  {candidate.source === "maru" && (
                    <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium bg-[#F4F4F5] text-[#52525B] dark:bg-[#27272A] dark:text-[#A1A1AA]">MARU</span>
                  )}
                  {isRecommended && (
                    <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium bg-[#0066FF]/10 text-[#0066FF]">추천</span>
                  )}
                </button>
              );
            })}
          </div>

          {/* 응답 옵션 */}
          <div className="flex flex-wrap gap-2">
            {hasSelection && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => onSubmit("use_selected")}
                className="px-3 py-1.5 rounded-lg text-sm font-medium bg-[#0066FF] text-white hover:bg-[#0052CC] transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                선택한 문서 참고하기
              </button>
            )}
            {onUpload && (
              <button
                type="button"
                disabled={disabled}
                onClick={onUpload}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                  candidates.length ? "border border-[#D4D4D8] text-[#18181B] dark:text-[#FAFAFA] hover:border-[#0066FF]" : "bg-[#0066FF] text-white hover:bg-[#0052CC]"
                }`}
              >
                {candidates.length ? "다른 파일 올리기" : "참고할 파일 올리기"}
              </button>
            )}
            <button
              type="button"
              disabled={disabled}
              onClick={() => onSubmit("skip")}
              className="px-3 py-1.5 rounded-lg text-sm font-medium border border-[#D4D4D8] text-[#71717A] dark:text-[#A1A1AA] hover:border-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#FAFAFA] transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {candidates.length ? "여기서 문서 참고 안하기" : "참고 없이 작성하기"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AnchorChoicePrompt;
