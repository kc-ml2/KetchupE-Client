import { loadConfig } from "../electron/config.js";
import { CaperClient, readCaperConfig } from "../electron/integrations/caper.js";
import { isoDate } from "../electron/workflows/daily-cash/dates.js";

loadConfig();

const reportDate = process.argv[2];
if (!reportDate) {
  console.error("Usage: npm run probe:caper -- YYYY-MM-DD");
  process.exitCode = 1;
} else {
  try {
    isoDate(reportDate);
    const config = readCaperConfig();
    if (!config.ok) {
      console.error("Caper configuration is incomplete:", config.issues.map((issue) => issue.message).join(" "));
      process.exitCode = 1;
    } else {
      const result = await new CaperClient(config.config).fetchCashStatus(reportDate);
      // Deliberately omit account identities, balances, totals and raw response data.
      console.log(JSON.stringify({
        ok: true,
        reportDate,
        query: result.query,
        rowCount: result.rowCount,
        currencyCounts: result.currencyCounts,
        responseHash: result.responseHash,
      }, null, 2));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const safe = /^Caper (?:API 요청이 실패했습니다 \(HTTP \d+\)\.|API에 연결하지 못했습니다\.|API 요청 시간이 초과했습니다|API가 JSON 응답을 반환하지 않았습니다\.|응답이 허용 크기를 초과했습니다\.)/.test(message);
    console.error(safe || process.env.CAPER_DEBUG === "1" ? message : "Caper live check failed. Use CAPER_DEBUG=1 locally for validation details.");
    process.exitCode = 1;
  }
}
