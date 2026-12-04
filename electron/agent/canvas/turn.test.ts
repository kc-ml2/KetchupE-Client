// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseCanvasTurn } from "./turn.ts";

describe("canvas chat turn", () => {
  it("reads one decision and drops keys the schema does not know", () => {
    expect(parseCanvasTurn('{"kind":"edit","ops":[{"op":"edit","block_id":"blk_1","feedback":"짧게","extra":1}]}')).toEqual({ kind: "edit", ops: [{ op: "edit", block_id: "blk_1", feedback: "짧게" }] });
    expect(parseCanvasTurn('{"kind":"choose","skip":true}')).toEqual({ kind: "choose", numbers: [], skip: true });
    expect(parseCanvasTurn('답: {"kind":"reply","message":"제3조입니다."')).toEqual({ kind: "reply", message: "제3조입니다." });
  });

  it("refuses unknown kinds and empty edits", () => {
    expect(() => parseCanvasTurn('{"kind":"delete_all"}')).toThrow();
    expect(() => parseCanvasTurn('{"kind":"edit","ops":[]}')).toThrow();
    expect(() => parseCanvasTurn("모르겠어요")).toThrow();
  });
});
