import type { BusinessWorkflowDefinition } from "../contracts.js";

export const groupwareApprovalWorkflow: BusinessWorkflowDefinition = {
  id: "groupware_approval",
  title: "그룹웨어 전자결재",
  description: "그룹웨어 전자결재에 기안서를 작성하고 사람의 검토·승인 후 상신합니다. 로그인은 전용 Edge 창에서 직접 입력하며 작업 종료 후 로그아웃합니다.",
  examples: ["그룹웨어에 기안지 올려줘", "전자결재 상신해줘"],
  requiredIntegrations: ["groupware"],
};
