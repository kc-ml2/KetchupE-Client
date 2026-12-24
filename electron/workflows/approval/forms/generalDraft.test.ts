import { describe, expect, it } from "vitest";
import { generalDraftAdapter } from "./generalDraft.js";

describe("generalDraftAdapter", () => {
  it("builds a general draft with HTML body and default manual approval line", async () => {
    const draft = await generalDraftAdapter.prepare({
      title: "  테스트 기안  ",
      bodyText: "첫 문단\n줄바꿈\n\n둘째 문단 <tag>",
      opinion: "기안 의견",
    }, { env: {} });
    expect(draft).toEqual({
      kind: "general_draft",
      formName: "기안지",
      title: "테스트 기안",
      bodyHtml: "<p>첫 문단<br>줄바꿈</p><p>둘째 문단 &lt;tag&gt;</p>",
      opinion: "기안 의견",
      attachments: [],
      approvalLine: { policy: "manual" },
    });
  });

  it("accepts provided bodyHtml, attachments, and the default line policy", async () => {
    const draft = await generalDraftAdapter.prepare({
      title: "기안",
      bodyHtml: "<p>본문</p>",
      attachments: [{ path: "C:\\temp\\report.xlsx" }],
      approvalLine: { policy: "default" },
    }, { env: {} });
    expect(draft.bodyHtml).toBe("<p>본문</p>");
    expect(draft.attachments).toEqual([{ path: "C:\\temp\\report.xlsx" }]);
    expect(draft.approvalLine).toEqual({ policy: "default" });
  });

  it("rejects missing body, overlong title, and too many attachments", async () => {
    await expect(generalDraftAdapter.prepare({ title: "제목" }, { env: {} }))
      .rejects.toMatchObject({ code: "APPROVAL_INPUT_INVALID" });
    await expect(generalDraftAdapter.prepare({ title: "가".repeat(66), bodyText: "본문" }, { env: {} }))
      .rejects.toMatchObject({ code: "APPROVAL_INPUT_INVALID" });
    await expect(generalDraftAdapter.prepare({
      title: "제목",
      bodyText: "본문",
      attachments: Array.from({ length: 16 }, (_, index) => ({ path: `C:\\temp\\${index}.xlsx` })),
    }, { env: {} })).rejects.toMatchObject({ code: "APPROVAL_INPUT_INVALID" });
  });
});
