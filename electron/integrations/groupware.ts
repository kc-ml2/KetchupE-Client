export type GroupwareConfig = {
  baseUrl: string;
  /** Chrome DevTools Protocol endpoint of the dedicated Edge runner, when one is configured. */
  cdpUrl?: string;
};

export type GroupwareConfigIssue = {
  code: "missing_env" | "invalid_env";
  message: string;
  variables: readonly string[];
};

export type GroupwareConfigResult =
  | { ok: true; config: GroupwareConfig }
  | { ok: false; issues: readonly GroupwareConfigIssue[] };

const DEFAULT_BASE_URL = "https://kcg.kct.co.kr";
const ALLOWED_BASE_HOST = "kcg.kct.co.kr";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Reads groupware connection settings. Missing optional values never block unrelated workflows. */
export function readGroupwareConfig(env: NodeJS.ProcessEnv = process.env): GroupwareConfigResult {
  const baseRaw = env.KCG_BASE_URL?.trim() || DEFAULT_BASE_URL;
  const issues: GroupwareConfigIssue[] = [];

  let baseUrl: string | undefined;
  try {
    const parsed = new URL(baseRaw);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      parsed.hostname !== ALLOWED_BASE_HOST ||
      (parsed.pathname !== "/" && parsed.pathname !== "")
    ) {
      throw new Error("invalid");
    }
    baseUrl = parsed.origin;
  } catch {
    issues.push({
      code: "invalid_env",
      message: `KCG_BASE_URL은 https://${ALLOWED_BASE_HOST} 형식의 자격증명·쿼리·fragment 없는 주소여야 합니다.`,
      variables: ["KCG_BASE_URL"],
    });
  }

  let cdpUrl: string | undefined;
  const cdpRaw = env.KCG_CDP_URL?.trim();
  if (cdpRaw) {
    try {
      const parsed = new URL(cdpRaw);
      if (
        !["http:", "https:"].includes(parsed.protocol) ||
        !LOOPBACK_HOSTS.has(parsed.hostname) ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash ||
        (parsed.pathname !== "/" && parsed.pathname !== "")
      ) {
        throw new Error("invalid");
      }
      cdpUrl = parsed.origin;
    } catch {
      issues.push({
        code: "invalid_env",
        message: "KCG_CDP_URL은 자격증명·쿼리·fragment 없는 로컬 HTTP(S) 주소여야 합니다.",
        variables: ["KCG_CDP_URL"],
      });
    }
  }

  if (issues.length) return { ok: false, issues };
  return { ok: true, config: { baseUrl: baseUrl!, ...(cdpUrl ? { cdpUrl } : {}) } };
}

export type GroupwareCdpProbe =
  | { ok: true; browser: string }
  | { ok: false; reason: "unreachable" | "invalid_response" };

/** Side-effect-free reachability check for an already running Edge/CDP endpoint. */
export async function probeGroupwareCdp(
  cdpUrl: string,
  fetchImpl: typeof globalThis.fetch = fetch,
): Promise<GroupwareCdpProbe> {
  try {
    const response = await fetchImpl(new URL("/json/version", `${cdpUrl.replace(/\/+$/, "")}/`), {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return { ok: false, reason: "invalid_response" };
    const body = await response.json() as { Browser?: unknown };
    return typeof body.Browser === "string" && body.Browser
      ? { ok: true, browser: body.Browser }
      : { ok: false, reason: "invalid_response" };
  } catch {
    return { ok: false, reason: "unreachable" };
  }
}
