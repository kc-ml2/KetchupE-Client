import dotenv from "dotenv";
import { comparePlanLabels } from "../electron/integrations/clef.js";

dotenv.config({ quiet: true });
for (const [example, prior] of [
  ["표현 차이", "예시상사 관리비"],
  ["다른 거래", "가상리조트 휴양시설 이용료"],
  ["근거 부족", "기타 지급"],
]) {
  const decision = await comparePlanLabels({ weekly: "관리비 / 예시상사", prior, sameAmount: true, sameDirection: true });
  console.log(example, decision.choice, decision.confidence);
}
