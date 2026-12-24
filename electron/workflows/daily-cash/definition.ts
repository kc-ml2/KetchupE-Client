import type { BusinessWorkflowDefinition } from "../contracts.js";

export const dailyCashWorkflow: BusinessWorkflowDefinition = {
  id: "daily_cash",
  title: "일일자금일보",
  description: "MARU의 전일 일보·주간계획, Caper KC 자금현황, 하나은행 최초고시로 검증된 구조화된 일일자금일보를 만듭니다. 검토 후 원본에 날짜 또는 비교 시트를 반영합니다.",
  examples: ["일일자금일보 작성해줘", "어제 기준 자금 현황을 대사해줘"],
  excelWrites: ["dailyCash.appendDate", "dailyCash.replaceComparison"],
  requiredIntegrations: ["caper", "maru"],
};
