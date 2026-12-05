import { useState } from "react";
import { CanvasTermValue } from "@app-types/CanvasEdit.types";
import { MissingTerm } from "@app-types/Canvas.types";
import KetchupE from "@images/rag.png";

interface MissingTermsFormProps {
  terms: MissingTerm[];
  disabled?: boolean;
  onSubmit: (terms: CanvasTermValue[]) => boolean;
}

const getTermKey = (term: MissingTerm): string => term.term_key || term.label;

const MissingTermsForm = ({
  terms,
  disabled = false,
  onSubmit,
}: MissingTermsFormProps) => {
  const [values, setValues] = useState<Record<string, string>>({});

  const normalizedTerms = terms.map((term) => ({
    ...term,
    term_key: getTermKey(term),
  }));

  const hasValue = normalizedTerms.some(
    (term) => values[term.term_key]?.trim(),
  );

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled || !hasValue) return;

    const submittedTerms = normalizedTerms
      .map((term) => ({
        term_key: term.term_key,
        label: term.label,
        value: values[term.term_key]?.trim() ?? "",
      }))
      .filter((term) => term.value);

    if (submittedTerms.length === 0) return;
    if (!onSubmit(submittedTerms)) return;
    setValues({});
  };

  if (normalizedTerms.length === 0) return null;

  const filled = normalizedTerms.filter((term) => values[term.term_key]?.trim()).length;

  return (
    <div className="flex flex-col mt-4 mb-3 items-start">
      <div className="flex items-start flex-row w-full max-w-2xl">
        <img src={KetchupE} alt="Assistant" className="w-7 h-7 object-cover" />
        <form
          onSubmit={handleSubmit}
          className="ml-0 mr-12 w-full max-w-[85%] overflow-hidden rounded-2xl rounded-br-md border border-[#E4E4E7] bg-white shadow-sm dark:border-[#27272A] dark:bg-[#18181B]"
        >
          <div className="flex items-baseline justify-between gap-3 px-4 pt-3 pb-2">
            <h3 className="text-sm font-semibold text-[#18181B] dark:text-[#FAFAFA]">작성이 필요한 항목</h3>
            <span className="shrink-0 text-xs text-[#A1A1AA]">{filled}/{normalizedTerms.length}</span>
          </div>

          {/* 항목 이름과 설명은 한 줄에, 입력칸은 그 오른쪽(좁으면 아래)에 둬서 카드가 길어지지 않게 한다. */}
          <div className="divide-y divide-[#F4F4F5] border-y border-[#F4F4F5] dark:divide-[#27272A] dark:border-[#27272A]">
            {normalizedTerms.map((term) => (
              <label key={term.term_key} className="grid items-center gap-x-3 gap-y-1.5 px-4 py-2 sm:grid-cols-[minmax(0,1fr)_13rem]">
                <span className="min-w-0 truncate text-sm" title={term.description ? `${term.label} · ${term.description}` : term.label}>
                  <span className="font-medium text-[#18181B] dark:text-[#FAFAFA]">{term.label}</span>
                  {term.description && <span className="ml-1.5 text-xs text-[#71717A] dark:text-[#A1A1AA]">{term.description}</span>}
                </span>
                <input
                  value={values[term.term_key] ?? ""}
                  onChange={(event) =>
                    setValues((prev) => ({
                      ...prev,
                      [term.term_key]: event.target.value,
                    }))
                  }
                  placeholder="값 입력"
                  disabled={disabled}
                  className="h-8 w-full rounded-lg border border-[#E4E4E7] bg-[#FAFAFA] px-2.5 text-sm text-[#18181B] outline-none transition-colors placeholder:text-[#A1A1AA] focus:border-[#A1A1AA] focus:bg-white disabled:cursor-not-allowed disabled:opacity-60 dark:border-[#3F3F46] dark:bg-[#0F0F0F] dark:text-[#FAFAFA] dark:focus:border-[#71717A]"
                />
              </label>
            ))}
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-2.5">
            <p className="text-xs text-[#71717A] dark:text-[#A1A1AA]">입력한 값만 초안에 반영합니다. 채팅으로 알려 주셔도 됩니다.</p>
            <button
              type="submit"
              disabled={disabled || !hasValue}
              className="shrink-0 rounded-full bg-[#18181B] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#3F3F46] disabled:cursor-not-allowed disabled:opacity-40 dark:bg-[#FAFAFA] dark:text-[#18181B] dark:hover:bg-[#E4E4E7]"
            >
              적용
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default MissingTermsForm;
