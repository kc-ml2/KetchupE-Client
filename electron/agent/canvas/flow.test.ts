// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentStreamEvent } from "../../../src/app-types/Agent.types.ts";
import type { CanvasInterrupt } from "../../../src/app-types/CanvasEdit.types.ts";
import { openAgentDb } from "../../db/openAgentDb.ts";
import { Tomato } from "../../tomato/tomato.ts";
import { createFixtureClient } from "../modelClient.ts";
import { DEFAULT_POLICY_PROFILE } from "../policy.ts";
import { createThread, ensureWorkspace, getRun, loadThread } from "../store.ts";
import { readTrace } from "../trace.ts";
import type { ExternalDocumentRef } from "../contracts.ts";
import type { ChoiceQuestion } from "../decision.ts";
import { CanvasFlow, anchorRelevance } from "./flow.ts";
import { findCanvasByRun, headVersion } from "./store.ts";

const draftJson = (title: string) => JSON.stringify({
  metadata: { title, parties: [{ label: "갑", name: "A사" }] },
  sections: [
    { section_type: "preamble", title: "전문", blocks: [{ text: "갑 A사와 을 {{을 회사명}}은 다음과 같이 계약한다.", source_refs: [] }] },
    { section_type: "article", title: "제1조 (대금)", blocks: [{ text: "대금은 {{계약 금액}}으로 한다.", source_refs: [] }] },
  ],
  missing_terms: [{ label: "계약 금액", description: "총액" }],
});

let temporary: string;
let tomato: Tomato;
const db = openAgentDb(":memory:");
const workspace = ensureWorkspace(db);
const events: AgentStreamEvent[] = [];

function flow(completions: string[] | ((prompt: string) => string), extra: Partial<ConstructorParameters<typeof CanvasFlow>[0]> = {}) {
  return new CanvasFlow({
    db,
    model: extra.model ?? createFixtureClient({ decide: [], complete: completions }),
    retrieval: {
      search: (query, collections, limit) => tomato.search(query, { collections, mode: "keyword", limit }),
      getChunks: (ids) => tomato.getChunks(ids),
      listSources: (collections) => tomato.listSources(collections),
      getSourceChunks: (sourceId) => tomato.getSourceChunks(sourceId),
    },
    profile: DEFAULT_POLICY_PROFILE,
    activeCollections: () => ["work"],
    emit: (event) => events.push(event),
    ...extra,
  });
}

/** Nothing to reference was found: the flow asks first; these tests answer "write without one". */
async function withoutReference(instance: CanvasFlow, runId: string) {
  const asked = lastInterrupt();
  expect(asked).toMatchObject({ type: "awaiting_anchor_choice", candidates: [] });
  await instance.resumeAnchorChoice(runId, { document_ids: [], skip: true, anchor_only: false }).done;
}

const lastInterrupt = () => (events.filter((event) => event.type === "ask_user").at(-1)?.payload as { interrupt: CanvasInterrupt }).interrupt;

beforeAll(async () => {
  temporary = await mkdtemp(join(tmpdir(), "canvas-flow-"));
  const docs = join(temporary, "docs");
  await mkdir(docs);
  await writeFile(join(docs, "표준 용역계약서.md"), "# 표준 용역계약서\n\n## 제1조 목적\n\n본 계약은 용역의 범위를 정한다.\n");
  await writeFile(join(docs, "표준 위탁계약서.md"), "# 표준 위탁계약서\n\n## 제1조 목적\n\n본 계약은 위탁 업무를 정한다.\n");
  await writeFile(join(docs, "회의록.md"), "# 회의록\n\n계약 금액은 천만원으로 논의했다.\n");
  tomato = new Tomato(join(temporary, "home"));
  await tomato.registerCollection(docs, "work");
});

afterAll(async () => {
  await rm(temporary, { recursive: true, force: true });
});

describe("canvas flow", () => {
  it("cancels a waiting canvas, preserving its draft and rejecting later edits", async () => {
    const thread = createThread(db, workspace.id);
    const instance = flow([draftJson("초안")]);
    const handle = instance.start({ workspaceId: workspace.id, threadId: thread.id, instruction: "초안 작성", canvasType: "generic" });
    await handle.done;
    await withoutReference(instance, handle.runId);
    expect(getRun(db, handle.runId).status).toBe("waiting_user");
    const lastSeq = events.filter((event) => event.runId === handle.runId).at(-1)!.seq;
    instance.cancel(handle.runId);
    expect(getRun(db, handle.runId).status).toBe("cancelled");
    expect(findCanvasByRun(db, handle.runId)).toBeDefined();
    expect(events.at(-1)).toMatchObject({ runId: handle.runId, type: "failed", payload: { code: "CANCELLED" } });
    expect(events.at(-1)!.seq).toBeGreaterThan(lastSeq);
    expect(() => instance.applyEdit(handle.runId, { op: "finalize" })).toThrow("편집을 기다리는");
  });

  it("ranks template candidates by bigram relevance", () => {
    expect(anchorRelevance("A사와 용역 계약서 작성", "표준 용역계약서.md")).toBeGreaterThan(anchorRelevance("A사와 용역 계약서 작성", "표준 위탁계약서.md"));
  });

  it("asks which standard to use when ambiguous, drafts, edits with versions, undo, and finalizes", async () => {
    const thread = createThread(db, workspace.id);
    const instance = flow(["contract", draftJson("용역 계약서"), "대금은 이천만원으로 한다.", draftJson("용역 계약서 v2")]);
    const started = instance.start({ workspaceId: workspace.id, threadId: thread.id, instruction: "A사와 계약서 작성해줘" });
    await started.done;
    expect(getRun(db, started.runId)).toMatchObject({ status: "waiting_user", kind: "canvas" });
    const choice = lastInterrupt();
    expect(choice.type).toBe("awaiting_anchor_choice");
    if (choice.type !== "awaiting_anchor_choice") throw new Error("unexpected");
    expect(choice.candidates.map((candidate) => candidate.name).sort()).toEqual(["표준 용역계약서.md", "표준 위탁계약서.md"]);

    await instance.resumeAnchorChoice(started.runId, { document_ids: [choice.candidates[0].document_id], skip: false, anchor_only: false }).done;
    const edit = lastInterrupt();
    expect(edit.type).toBe("awaiting_edit");
    if (edit.type !== "awaiting_edit") throw new Error("unexpected");
    expect(edit.can_undo).toBe(false);
    expect(edit.missing_parties?.map((party) => party.label)).toEqual(["을"]);
    const canvas = findCanvasByRun(db, started.runId)!;
    expect(canvas.references.some((ref) => ref.kind === "anchor")).toBe(true);
    const v1 = headVersion(db, canvas)!;
    expect(v1.payload.missing_terms.map((term) => term.label)).toEqual(["을 회사명", "계약 금액"]);
    expect(v1.payload.metadata.parties).toEqual([{ label: "갑", role: "client", name: "A사", address: "", representative: "" }, { label: "을", role: "vendor", name: "", address: "", representative: "" }]);
    // The reference question is said in chat, then the card answer and the ready message naming what was referenced.
    expect(loadThread(db, thread.id).messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toContain(`참고한 기존 계약서: ${choice.candidates[0].name}`);

    // set_terms: no LLM
    await instance.applyEdit(started.runId, { op: "set_terms", terms: [{ label: "계약 금액", value: "천만원" }] }, "미정 항목 입력").done;
    const v2 = headVersion(db, findCanvasByRun(db, started.runId)!)!;
    expect(v2.payload.sections[1].blocks[0].text).toBe("대금은 천만원으로 한다.");
    expect(v2.payload.missing_terms.map((term) => term.label)).toEqual(["을 회사명"]);
    expect(lastInterrupt()).toMatchObject({ type: "awaiting_edit", can_undo: true, can_redo: false });

    // feedback edit: LLM rewrite of one block
    await instance.applyEdit(started.runId, { op: "edit", block_id: "blk_002_001", feedback: "이천만원으로" }).done;
    const v3 = headVersion(db, findCanvasByRun(db, started.runId)!)!;
    expect(v3.payload.sections[1].blocks[0].text).toBe("대금은 이천만원으로 한다.");

    // undo moves the head pointer, redo comes back
    await instance.applyEdit(started.runId, { op: "undo" }).done;
    expect(findCanvasByRun(db, started.runId)!.headVersionId).toBe(v2.id);
    expect(lastInterrupt()).toMatchObject({ type: "awaiting_edit", can_undo: true, can_redo: true });
    await instance.applyEdit(started.runId, { op: "redo" }).done;
    expect(findCanvasByRun(db, started.runId)!.headVersionId).toBe(v3.id);

    // malformed op → error surfaced, no new version
    await instance.applyEdit(started.runId, { op: "delete", block_id: "nope" }).done;
    expect(lastInterrupt()).toMatchObject({ type: "awaiting_edit", error: "블록을 찾을 수 없습니다: nope" });
    expect(findCanvasByRun(db, started.runId)!.headVersionId).toBe(v3.id);

    // regenerate keeps filled parties
    await instance.applyEdit(started.runId, { op: "regenerate", feedback: "더 간결하게" }).done;
    const v4 = headVersion(db, findCanvasByRun(db, started.runId)!)!;
    expect(String(v4.payload.metadata.title)).toBe("용역 계약서 v2");

    await instance.applyEdit(started.runId, { op: "finalize" }, "문서 확정").done;
    expect(getRun(db, started.runId).status).toBe("completed");
    expect(findCanvasByRun(db, started.runId)!.status).toBe("finalized");
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toContain("확정");
    expect(readTrace(db, started.runId).filter((event) => event.type === "canvas.updated").length).toBeGreaterThanOrEqual(5);
    expect(events.some((event) => event.type === "canvas")).toBe(true);
  });

  it("shows even a lone template first, recommended, and restores the view after a pause", async () => {
    const thread = createThread(db, workspace.id);
    const instance = flow(["proposal", draftJson("워크숍 기안")]);
    await writeFile(join(temporary, "docs", "기안서 양식.md"), "# 기안서 양식\n\n## 제목\n\n기안 제목을 적는다.\n\n## 본문\n\n배경과 내용, 기대효과를 적는다.\n");
    await tomato.sync("work");
    const started = instance.start({ workspaceId: workspace.id, threadId: thread.id, instruction: "워크숍 기안서 써줘" });
    await started.done;
    const choice = instance.view(started.runId).interrupt;
    if (choice?.type !== "awaiting_anchor_choice") throw new Error("expected the template to be shown before drafting");
    expect(choice.candidates.map((candidate) => candidate.name)).toEqual(["기안서 양식.md"]);
    expect(choice.recommended).toEqual([choice.candidates[0].document_id]);
    expect(findCanvasByRun(db, started.runId)).toBeUndefined();
    await instance.resumeAnchorChoice(started.runId, { document_ids: choice.recommended!, skip: false, anchor_only: false }).done;
    const view = instance.view(started.runId);
    expect(view.interrupt?.type).toBe("awaiting_edit");
    expect(view.canvas?.canvas_type).toBe("proposal");
    expect(findCanvasByRun(db, started.runId)!.references.filter((ref) => ref.kind === "anchor").length).toBeGreaterThan(0);
    const source = findCanvasByRun(db, started.runId)!.references[0];
    expect(instance.sourcePath(view.canvas!.canvas_id, source.document_id)).toBe(source.path);
  });

  it("keeps the run editable when a regenerate fails", async () => {
    const thread = createThread(db, workspace.id);
    const instance = flow(["generic", draftJson("메모"), "죄송합니다, JSON이 아닙니다"]);
    const started = instance.start({ workspaceId: workspace.id, threadId: thread.id, instruction: "아무 문서" });
    await started.done;
    await withoutReference(instance, started.runId);
    const before = findCanvasByRun(db, started.runId)!.headVersionId;
    await instance.applyEdit(started.runId, { op: "regenerate", feedback: "더 길게" }).done;
    expect(getRun(db, started.runId).status).toBe("waiting_user");
    expect(findCanvasByRun(db, started.runId)!.headVersionId).toBe(before);
    expect(lastInterrupt()).toMatchObject({ type: "awaiting_edit" });
    expect((lastInterrupt() as { error?: string }).error).toContain("재작성 실패");
    // still editable afterwards
    await instance.applyEdit(started.runId, { op: "set_terms", terms: [{ label: "계약 금액", value: "1원" }] }).done;
    expect(findCanvasByRun(db, started.runId)!.headVersionId).not.toBe(before);
  });

  it("fails cleanly when the model returns no JSON tree", async () => {
    const thread = createThread(db, workspace.id);
    const instance = flow(["generic", "죄송합니다"]);
    const started = instance.start({ workspaceId: workspace.id, threadId: thread.id, instruction: "아무 문서" });
    await started.done;
    await withoutReference(instance, started.runId);
    expect(getRun(db, started.runId)).toMatchObject({ status: "failed", errorCode: "MODEL_PROTOCOL" });
  });

  it("recommends MARU contracts with the decision model, then drafts, answers and edits through chat", async () => {
    const thread = createThread(db, workspace.id);
    const maruDir = join(temporary, "maru");
    await mkdir(maruDir, { recursive: true });
    await writeFile(join(maruDir, "A사_용역계약서_2025.md"), "# A사 용역계약서\n\n## 제5조 지체상금\n\n지체 1일당 계약금액의 1천분의 1을 지체상금으로 한다.\n");
    const stored: ExternalDocumentRef[] = [
      { refId: "r1", provider: "maru", storageId: "s1", storageName: "법무팀", path: "계약/A사_용역계약서_2025.md" },
      { refId: "r2", provider: "maru", storageId: "s1", storageName: "법무팀", path: "계약/임대차계약서.hwp" },
      { refId: "r3", provider: "maru", storageId: "s1", storageName: "법무팀", path: "회의록/계약 검토.zip" },
    ];
    const loaded: string[] = [];
    const questions: ChoiceQuestion[] = [];
    const prompts: Array<{ system?: string; prompt: string }> = [];
    const turns = [
      JSON.stringify({ kind: "reply", message: "1번은 A사와 맺은 용역계약서입니다." }),
      "set after start",
      JSON.stringify({ kind: "reply", message: "참고한 A사 용역계약서 제5조는 지체 1일당 1천분의 1입니다." }),
      JSON.stringify({ kind: "edit", ops: [{ op: "set_terms", terms: [{ label: "계약 금액", value: "3천만원" }] }] }) + " 이상입니다",
      "모르겠어요",
      JSON.stringify({ kind: "choose", numbers: [2] }),
      JSON.stringify({ kind: "finalize" }),
    ];
    const model = createFixtureClient({ decide: [] });
    model.complete = async (input) => {
      prompts.push(input);
      if (input.system) return turns.shift() ?? "{}";
      return input.prompt.includes("분류하라") ? "contract" : draftJson("A사 용역 계약서");
    };
    const instance = flow([], {
      model,
      external: {
        find: async () => stored,
        load: async (_threadId, document) => {
          loaded.push(document.refId);
          return tomato.ingestFile(join(maruDir, "A사_용역계약서_2025.md"), "maru_r1", `법무팀/${document.path}`);
        },
      },
      decide: async (_state, question) => {
        questions.push(question);
        const ids = Object.keys(question.criteria);
        const pick = ids.find((id) => question.criteria[id].includes("A사"))!;
        return { choice: pick, confidence: 0.8, probabilities: Object.fromEntries(ids.map((id) => [id, id === pick ? 0.8 : 0.05])) };
      },
    });
    const started = instance.start({ workspaceId: workspace.id, threadId: thread.id, instruction: "A사와 용역 계약서 작성해줘" });
    await started.done;
    const choice = lastInterrupt();
    if (choice.type !== "awaiting_anchor_choice") throw new Error("expected a reference choice");
    // Unreadable or other-kind files are dropped; MARU candidates are labelled and the decision model's pick is recommended.
    const stored1 = choice.candidates.find((candidate) => candidate.name === "법무팀/계약/A사_용역계약서_2025.md")!;
    expect(stored1).toMatchObject({ source: "maru", location: "법무팀" });
    expect(choice.candidates.some((candidate) => candidate.name.endsWith(".zip"))).toBe(false);
    expect(choice.recommended).toEqual([stored1.document_id]);
    turns[1] = JSON.stringify({ kind: "choose", numbers: [choice.candidates.indexOf(stored1) + 1] });
    expect(Object.keys(questions[0].criteria)).toContain("none");
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toContain("참고하려고 합니다");

    // A question about a candidate is answered and the choice keeps waiting.
    await instance.resume(started.runId, "1번은 무슨 계약서야?").done;
    expect(getRun(db, started.runId).status).toBe("waiting_user");
    expect(lastInterrupt().type).toBe("awaiting_anchor_choice");
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toBe("1번은 A사와 맺은 용역계약서입니다.");
    expect(JSON.parse(prompts.at(-1)!.prompt)).toMatchObject({ stage: "choose_reference", userText: "1번은 무슨 계약서야?" });

    // Choosing in chat drafts with the stored contract and says which one was referenced.
    await instance.resume(started.runId, "추천대로 진행해").done;
    expect(loaded).toEqual(["r1"]);
    expect(lastInterrupt().type).toBe("awaiting_edit");
    const canvas = findCanvasByRun(db, started.runId)!;
    expect(canvas.references.some((ref) => ref.kind === "anchor" && ref.document_name.includes("A사_용역계약서"))).toBe(true);
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toContain("참고한 기존 계약서: A사_용역계약서_2025.md (MARU · 법무팀)");

    // A question mid-draft is answered from the draft and its references, without a new version.
    const head = canvas.headVersionId;
    await instance.resume(started.runId, "참고한 계약서에서 지체상금은 어떻게 돼 있어?").done;
    expect(findCanvasByRun(db, started.runId)!.headVersionId).toBe(head);
    const asked = JSON.parse(prompts.at(-1)!.prompt);
    expect(asked.stage).toBe("edit");
    expect(asked.draft.blocks).toContain("[blk_002_001]");
    expect(asked.references.some((ref: { excerpt: string }) => ref.excerpt.includes("지체상금"))).toBe(true);

    // A natural-language edit (with a trailing sentence the parser tolerates) becomes ops and a new version.
    await instance.resume(started.runId, "계약 금액은 3천만원이야").done;
    const edited = headVersion(db, findCanvasByRun(db, started.runId)!)!;
    expect(edited.payload.sections[1].blocks[0].text).toBe("대금은 3천만원으로 한다.");
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toBe("말씀하신 내용을 초안에 반영했습니다.");

    // An unreadable decision keeps the draft; a choice made in the wrong stage is explained.
    await instance.resume(started.runId, "음").done;
    expect(getRun(db, started.runId).status).toBe("waiting_user");
    expect(findCanvasByRun(db, started.runId)!.headVersionId).toBe(edited.id);
    await instance.resume(started.runId, "2번 참고해").done;
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toContain("초안은 이미 작성되었습니다");

    await instance.resume(started.runId, "이대로 확정해줘").done;
    expect(getRun(db, started.runId).status).toBe("completed");
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toContain("참고: A사_용역계약서_2025.md");
    expect(readTrace(db, started.runId).filter((event) => event.payload.purpose === "canvas_turn").map((event) => event.payload.decision)).toEqual(["reply", "choose", "reply", "edit", "error", "choose_wrong_stage", "finalize"]);
  });

  it("falls back to name similarity when the decision model fails, and cancels from chat", async () => {
    const thread = createThread(db, workspace.id);
    const instance = flow(["contract"], {
      external: { find: async () => [{ refId: "x1", provider: "maru", storageId: "s", path: "용역계약서.pdf" }], load: async () => { throw new Error("unused"); } },
      decide: async () => { throw new Error("offline"); },
    });
    const started = instance.start({ workspaceId: workspace.id, threadId: thread.id, instruction: "용역계약서 작성" });
    await started.done;
    const choice = lastInterrupt();
    if (choice.type !== "awaiting_anchor_choice") throw new Error("expected a reference choice");
    expect(choice.recommended?.length).toBe(1);
    await instance.resume(started.runId, "취소").done;
    expect(getRun(db, started.runId).status).toBe("cancelled");
  });

  it("asks instead of drafting when nothing to reference is found: search by name, upload, then draft from the upload", async () => {
    const thread = createThread(db, workspace.id);
    const uploadDir = join(temporary, "upload");
    await mkdir(uploadDir, { recursive: true });
    await writeFile(join(uploadDir, "B사_NDA.md"), "# 비밀유지계약서\n\n## 제2조 비밀정보\n\n비밀정보는 서면으로 표시된 정보를 말한다.\n");
    const turns = [
      JSON.stringify({ kind: "reply", message: "참고할 파일을 올리거나 찾을 문서를 알려 주세요." }),
      JSON.stringify({ kind: "search", query: "NDA" }),
    ];
    const queries: string[][] = [];
    const model = createFixtureClient({ decide: [] });
    model.complete = async (input) => input.system ? turns.shift() ?? "{}" : input.prompt.includes("분류하라") ? "contract" : draftJson("B사 비밀유지계약서");
    const instance = flow([], {
      model,
      external: { find: async ({ queries: asked }) => { queries.push(asked); return []; }, load: async () => { throw new Error("unused"); } },
      uploads: { ingest: async (path) => tomato.ingestFile(path, "upload_test", "B사_NDA.md") },
      activeCollections: () => [],
    });
    // Neither a local template nor a stored contract matches this kind of request.
    const started = instance.start({ workspaceId: workspace.id, threadId: thread.id, instruction: "B사와 비밀유지 협약 작성해줘" });
    await started.done;
    expect(lastInterrupt()).toMatchObject({ type: "awaiting_anchor_choice", candidates: [], can_upload: true });
    expect(findCanvasByRun(db, started.runId)).toBeUndefined();
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toContain("참고할 기존 계약서를 찾지 못했습니다");

    // A vague yes does not write without a reference; a named search looks again and says it found nothing.
    await instance.resume(started.runId, "응").done;
    expect(lastInterrupt().type).toBe("awaiting_anchor_choice");
    await instance.resume(started.runId, "NDA 찾아봐").done;
    expect(queries.at(-1)).toEqual(["NDA"]);
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toContain('"NDA"');
    expect(findCanvasByRun(db, started.runId)).toBeUndefined();

    // An uploaded file becomes a selected candidate; the person confirms, and the draft names it.
    expect(() => instance.uploadReferences(started.runId, [join(uploadDir, "사진.png")])).toThrow("PDF");
    await instance.uploadReferences(started.runId, [join(uploadDir, "B사_NDA.md")]).done;
    const choice = lastInterrupt();
    if (choice.type !== "awaiting_anchor_choice") throw new Error("expected the choice to wait again");
    expect(choice.candidates).toMatchObject([{ name: "B사_NDA.md", source: "upload" }]);
    expect(choice.recommended).toEqual([choice.candidates[0].document_id]);
    await instance.resumeAnchorChoice(started.runId, { document_ids: choice.recommended!, skip: false, anchor_only: false }).done;
    expect(lastInterrupt().type).toBe("awaiting_edit");
    expect(loadThread(db, thread.id).messages.at(-1)?.content).toContain("참고한 기존 계약서: B사_NDA.md (올린 파일)");
  });
});
