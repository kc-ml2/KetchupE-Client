// Resolve after dotenv initialization. Only this storage maps to the Finance share.
export const financeStorage = () => process.env.MARU_FINANCE_STORAGE_ID?.trim() || "finance";
