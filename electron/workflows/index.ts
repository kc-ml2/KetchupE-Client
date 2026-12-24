import { groupwareApprovalWorkflow } from "./approval/definition.js";
import { dailyCashWorkflow } from "./daily-cash/definition.js";
import { WorkflowRegistry } from "./registry.js";

/** Add business workflows here; integration requirements stay in each workflow's definition. */
export const businessWorkflows = new WorkflowRegistry([dailyCashWorkflow, groupwareApprovalWorkflow]);

export * from "./contracts.js";
export { WorkflowRegistry } from "./registry.js";
export { groupwareApprovalWorkflow } from "./approval/definition.js";
export { dailyCashWorkflow } from "./daily-cash/definition.js";
export * from "./approval/contracts.js";
export { ApprovalFormRegistry } from "./approval/registry.js";
export { generalDraftAdapter } from "./approval/forms/generalDraft.js";
