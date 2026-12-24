import { ApprovalError, type ApprovalFormAdapter } from "./contracts.js";

export class ApprovalFormRegistry {
  private readonly adapters = new Map<string, ApprovalFormAdapter>();

  constructor(adapters: readonly ApprovalFormAdapter[] = []) {
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter: ApprovalFormAdapter): this {
    if (!/^[a-z][a-z0-9_]*$/.test(adapter.kind)) throw new Error("전자결재 양식 ID 형식이 올바르지 않습니다.");
    if (!adapter.formName.trim()) throw new Error(`${adapter.kind}: 그룹웨어 양식명이 비어 있습니다.`);
    if (this.adapters.has(adapter.kind)) throw new Error(`중복 전자결재 양식: ${adapter.kind}`);
    this.adapters.set(adapter.kind, adapter);
    return this;
  }

  has(kind: string): boolean {
    return this.adapters.has(kind);
  }

  get(kind: string): ApprovalFormAdapter {
    const adapter = this.adapters.get(kind);
    if (!adapter) throw new ApprovalError("UNKNOWN_APPROVAL_KIND", `등록되지 않은 전자결재 양식입니다: ${kind}`);
    return adapter;
  }

  list(): readonly ApprovalFormAdapter[] {
    return [...this.adapters.values()];
  }

  kinds(): readonly string[] {
    return [...this.adapters.keys()];
  }
}
