import { z } from "zod";
import { ApprovalError, defineApprovalFormAdapter, type ApprovalPage } from "../contracts.js";

const FORM_NAME = "기안지";
const WORK_CATEGORY = "결재업무분류";
const MAX_ATTACHMENTS = 15;

const attachmentSchema = z.object({
  path: z.string().trim().min(1).max(4096).refine((value) => !value.includes("\0"), "파일 경로가 올바르지 않습니다."),
  name: z.string().min(1).max(255).optional(),
});

const inputSchema = z.object({
  title: z.string().trim().min(1).max(65),
  bodyHtml: z.string().min(1).max(200_000).optional(),
  bodyText: z.string().min(1).max(100_000).optional(),
  opinion: z.string().max(4_000).optional(),
  attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS).default([]),
  approvalLine: z.object({
    policy: z.enum(["default", "manual"]).default("manual"),
  }).strict().default({ policy: "manual" }),
}).refine((value) => value.bodyHtml !== undefined || value.bodyText !== undefined, {
  message: "본문이 필요합니다.",
  path: ["bodyHtml"],
});

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function textToHtml(text: string): string {
  return text.trim()
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeHtml(block).replaceAll("\n", "<br>")}</p>`)
    .join("");
}

function delay(page: ApprovalPage, ms: number): Promise<unknown> {
  return page.evaluate(`new Promise((resolve) => setTimeout(() => resolve(true), ${ms}))`);
}

async function showTab(page: ApprovalPage, name: "문서정보" | "결재선" | "첨부파일"): Promise<void> {
  const panelId = name === "문서정보" ? "ew_tab1" : name === "결재선" ? "ew_tab2" : "ew_tab3";
  const clicked = await page.evaluate<boolean>(`(() => {
    const target = ${JSON.stringify(name)};
    const tab = [...document.querySelectorAll("#eapDocReg_tabBox a")].find((el) => (el.textContent || "").trim() === target);
    if (!tab) return false;
    tab.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    return true;
  })()`);
  if (!clicked) throw new ApprovalError("FORM_CHANGED", `기안지 ${name} 탭을 찾을 수 없습니다.`);
  try {
    await page.waitFor(
      `(() => { const panel = document.querySelector("#${panelId}"); return !!panel && getComputedStyle(panel).display !== "none"; })()`,
      5_000,
    );
  } catch (error) {
    throw new ApprovalError("FORM_CHANGED", `기안지 ${name} 탭이 열리지 않았습니다.`, false, { cause: error });
  }
}

function visibleElementHelper(): string {
  return `const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);`;
}

export const generalDraftAdapter = defineApprovalFormAdapter({
  kind: "general_draft",
  title: "일반 기안지",
  formName: FORM_NAME,
  inputSchema,

  async prepare(input) {
    const bodyHtml = input.bodyHtml ?? textToHtml(input.bodyText ?? "");
    return {
      kind: "general_draft",
      formName: FORM_NAME,
      title: input.title,
      bodyHtml,
      ...(input.opinion !== undefined ? { opinion: input.opinion } : {}),
      attachments: input.attachments,
      approvalLine: input.approvalLine,
    };
  },

  async selectForm(page) {
    await page.waitFor(`document.querySelector("#eapSideBar_write")`, 15_000);
    const selectorOpen = await page.evaluate<boolean>(`(() => {
      const container = document.querySelector("#form_selector_container");
      return !!container && !!(container.offsetWidth || container.offsetHeight) && !!container.querySelector(".aw_li");
    })()`);
    if (!selectorOpen) {
      await page.click("#eapSideBar_write");
      await page.waitFor(`document.querySelector("#form_selector_container .aw_li")`, 10_000);
    }

    const tabActive = await page.evaluate<boolean>(`(() => {
      const active = document.querySelector("#eapWorkSelect_tabs li.active");
      return !!active && /결재업무\\s*분류/.test(active.textContent || "");
    })()`);
    if (!tabActive) {
      const clicked = await page.evaluate<boolean>(`(() => {
        const tab = [...document.querySelectorAll("#eapWorkSelect_tabs li a")].find((el) => /결재업무\\s*분류/.test(el.textContent || ""));
        if (!tab) return false;
        tab.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        return true;
      })()`);
      if (!clicked) throw new ApprovalError("FORM_CHANGED", "결재업무 분류 탭을 찾을 수 없습니다.");
      await delay(page, 500);
    }

    await page.evaluate(`(() => {
      const node = [...document.querySelectorAll("#eapWorkSelect_workClTree .dynatree-title")]
        .find((el) => (el.textContent || "").trim() === ${JSON.stringify(WORK_CATEGORY)});
      if (node) node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      return true;
    })()`);
    await delay(page, 400);

    await page.fill("#eapWorkSelect_searchWord", FORM_NAME);
    const searched = await page.evaluate<boolean>(`(() => {
      const workBox = window.EapWorkSelect?.workBox;
      if (!workBox || typeof workBox.search !== "function") return false;
      workBox.search(${JSON.stringify(FORM_NAME)});
      return true;
    })()`);
    if (!searched) throw new ApprovalError("FORM_CHANGED", "결재 양식 검색 기능을 찾을 수 없습니다.");

    const matchingItem = `(() => {
      const name = ${JSON.stringify(FORM_NAME)};
      const text = (el) => (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
      return [...document.querySelectorAll("#form_selector_container .aw_li")]
        .find((li) => text(li.querySelector(".form") || li) === name) || null;
    })()`;
    try {
      await page.waitFor(`Boolean(${matchingItem})`, 5_000);
    } catch (error) {
      throw new ApprovalError("FORM_NOT_FOUND", `그룹웨어에서 ${FORM_NAME} 양식을 찾을 수 없습니다.`, false, { cause: error });
    }

    const opened = await page.evaluate<boolean>(`(() => {
      const item = ${matchingItem};
      const button = item?.querySelector(".btn_write");
      if (!button) return false;
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      return true;
    })()`);
    if (!opened) throw new ApprovalError("FORM_NOT_FOUND", `${FORM_NAME} 양식의 작성 버튼을 찾을 수 없습니다.`);

    try {
      await page.waitFor(`document.querySelector("#eapDocReg_docSubject")`, 15_000);
    } catch (error) {
      throw new ApprovalError("FORM_CHANGED", `${FORM_NAME} 작성 화면을 열지 못했습니다.`, false, { cause: error });
    }
    await delay(page, 600);

    const formName = await page.evaluate<string>(`(document.querySelector("#eapDocReg_workName")?.textContent || "").trim()`);
    if (formName !== FORM_NAME) {
      throw new ApprovalError("FORM_CHANGED", `선택한 양식이 ${FORM_NAME}이 아닙니다.`);
    }
  },

  async fill(page, draft) {
    if (!draft.bodyHtml) throw new ApprovalError("APPROVAL_INPUT_INVALID", "기안지 본문이 비어 있습니다.");
    await page.fill("#eapDocReg_docSubject", draft.title);
    if (draft.opinion !== undefined) await page.fill("#eapDocReg_draftOpinCn", draft.opinion);

    const bodySet = await page.evaluate<boolean>(`(() => {
      const outer = [...document.querySelectorAll("iframe")].find((frame) => /^NamoSE_Ifr__/.test(frame.id));
      const inner = outer?.contentDocument
        ? [...outer.contentDocument.querySelectorAll("iframe")].find((frame) => /^NamoSE_editorframe_/.test(frame.id))
        : undefined;
      const body = inner?.contentDocument?.body;
      if (!body) throw new Error("본문 편집 영역을 찾을 수 없습니다.");
      body.innerHTML = ${JSON.stringify(draft.bodyHtml)};
      body.dispatchEvent(new Event("input", { bubbles: true }));
      inner?.dispatchEvent(new Event("load"));
      return body.innerHTML.length > 0;
    })()`);
    if (!bodySet) throw new ApprovalError("FORM_CHANGED", "기안지 본문을 입력하지 못했습니다.");

    if (draft.attachments.length) {
      await showTab(page, "첨부파일");
      await page.setFiles('input[type="file"][name="files[]"]', draft.attachments.map((file) => file.path));
      try {
        await page.waitFor(`(() => {
          const fileBox = window.EapDocReg?.fileBox;
          if (!fileBox || typeof fileBox.getFileList !== "function") return false;
          const files = fileBox.getFileList();
          return Array.isArray(files) && files.length >= ${draft.attachments.length};
        })()`, 30_000);
      } catch (error) {
        throw new ApprovalError("ATTACHMENT_FAILED", "첨부파일 업로드를 확인하지 못했습니다.", false, { cause: error });
      }
      await showTab(page, "문서정보");
    }
  },

  async ensureApprovalLine(page, draft) {
    if (draft.approvalLine.policy === "preset") {
      throw new ApprovalError("APPROVAL_LINE_REQUIRED", "개인결재선 프리셋은 아직 지원하지 않습니다.");
    }
    const ready = await page.evaluate<boolean>(`(() => {
      const reg = window.EapDocReg;
      const getData = reg?.lineBox?.getData;
      if (typeof getData !== "function") return false;
      const list = getData.call(reg.lineBox);
      if (!Array.isArray(list)) return false;
      const finish = Boolean(reg?.dataCtrl?.data?.isDraftFinish);
      return list.length > 1 || finish;
    })()`);
    return ready ? "ready" : "manual_required";
  },

  async submit(page) {
    const clicked = await page.evaluate<boolean>(`(() => {
      ${visibleElementHelper()}
      const button = [...document.querySelectorAll("#eapDocReg_bottomBtns ._draftBtn, #eapDocReg_topMenu ._draftBtn, ._draftBtn")]
        .find(vis);
      if (!button) return false;
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      return true;
    })()`);
    if (!clicked) throw new ApprovalError("FORM_CHANGED", "기안지 결재상신 버튼을 찾을 수 없습니다.");

    try {
      await page.waitFor(`(() => {
        ${visibleElementHelper()}
        return [...document.querySelectorAll("#naon-cmm-confirm-ok, #naon-cmm-alert-confirm")].some(vis);
      })()`, 8_000);
    } catch (error) {
      throw new ApprovalError("SUBMIT_AMBIGUOUS", "결재상신 확인 창을 확인하지 못했습니다.", false, { cause: error });
    }

    const alert = await page.evaluate<{ visible: boolean; message: string }>(`(() => {
      ${visibleElementHelper()}
      const confirm = document.querySelector("#naon-cmm-alert-confirm");
      if (!confirm || !vis(confirm)) return { visible: false, message: "" };
      const box = document.querySelector("#naon-cmm-alert");
      return { visible: true, message: (box?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 300) };
    })()`);
    if (alert.visible) {
      await page.evaluate(`(() => {
        const button = document.querySelector("#naon-cmm-alert-confirm");
        if (button) button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        return true;
      })()`);
      const code = alert.message.includes("결재선") ? "APPROVAL_LINE_REQUIRED" : "FORM_CHANGED";
      throw new ApprovalError(code, `그룹웨어가 상신을 거부했습니다: ${alert.message || "필수 항목을 확인하세요."}`);
    }

    await page.evaluate(`(() => {
      const button = document.querySelector("#naon-cmm-confirm-ok");
      if (!button) throw new Error("상신 확인 버튼을 찾을 수 없습니다.");
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      return true;
    })()`);
  },

  async verifySubmitted(page) {
    try {
      await page.waitFor(`(() => {
        ${visibleElementHelper()}
        const form = document.querySelector("#eapDocReg_regForm");
        return !form || !vis(form);
      })()`, 30_000);
    } catch (error) {
      throw new ApprovalError(
        "SUBMIT_AMBIGUOUS",
        "상신 후 화면 상태를 확인하지 못했습니다. 그룹웨어에서 접수 여부를 직접 확인하세요.",
        false,
        { cause: error },
      );
    }
    return {};
  },
});
