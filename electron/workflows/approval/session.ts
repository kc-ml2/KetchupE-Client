import { ApprovalError, type ApprovalPage } from "./contracts.js";

export type ApprovalBrowser = ApprovalPage & { close(): void };
export type ApprovalPageOpener = (cdpUrl: string, baseUrl: string) => Promise<ApprovalBrowser>;

export const APPROVAL_HOME_PATH = "/ekp/scr/app/eapp/eapMain";
export const LOGIN_PATH = "/ekp/view/login/userLogin";
export const MAIN_HOME_PATH = "/ekp/main/home/homGwMain";

const loggedInExpression = `(() => {
  const loginForm = !!document.querySelector("#userId") || location.pathname.includes("/view/login/");
  const shell = !!document.querySelector("#eapSideBar_write, #eapMain, a.btn_logout, #layout_wrap");
  return !loginForm && shell;
})()`;

export async function isLoggedIn(page: ApprovalPage): Promise<boolean> {
  return await page.evaluate<boolean>(loggedInExpression);
}

/** Opens the approval main screen and waits for either the app shell or the login form. */
export async function openApprovalHome(page: ApprovalPage, baseUrl: string): Promise<void> {
  await page.navigate(`${baseUrl}${APPROVAL_HOME_PATH}`);
  await page.waitFor(`(() => {
    const ready = document.readyState === "complete";
    const target = !!(document.querySelector("#eapSideBar_write, #eapMain, a.btn_logout, #layout_wrap, #userId"));
    return ready && target;
  })()`, 15_000);
}

/** Opens the login screen and waits for the manual login form. */
export async function openLoginPage(page: ApprovalPage, baseUrl: string): Promise<void> {
  await page.navigate(`${baseUrl}${LOGIN_PATH}`);
  await page.waitFor(`!!document.querySelector("#userId") && !!document.querySelector("#btnLogin")`, 10_000);
}

/** Closes only known notice popups, preserving the user's other dialogs. */
export async function dismissNoticePopups(page: ApprovalPage): Promise<number> {
  const result = await page.evaluate<{ dismissed: number; remaining: number }>(`(async () => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    let dismissed = 0;
    for (let attempt = 0; attempt < 5; attempt++) {
      const popup = [...document.querySelectorAll(".popnoti_lyr")].find(vis);
      if (!popup) break;
      const checkbox = popup.querySelector("input[id^=popnoti_todayClose]");
      if (checkbox && !checkbox.checked) checkbox.click();
      const close = popup.querySelector("button[id^=popnoti_close]");
      if (!close) break;
      close.click();
      dismissed++;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const remaining = [...document.querySelectorAll(".popnoti_lyr")].filter(vis).length;
    return { dismissed, remaining };
  })()`);
  if (result.remaining > 0) {
    throw new ApprovalError("POPUP_BLOCKED", "그룹웨어 공지 팝업을 닫지 못했습니다.");
  }
  return result.dismissed;
}

/** Logs out through the main home screen. Does not close the Edge process. */
export async function logoutGroupware(page: ApprovalPage, baseUrl: string): Promise<boolean> {
  await page.navigate(`${baseUrl}${MAIN_HOME_PATH}`);
  await page.waitFor(`(() => Boolean(document.querySelector("a.btn_logout, #userId")) && document.readyState === "complete")()`, 15_000);
  if (await isLoggedIn(page)) {
    const clicked = await page.evaluate<boolean>(`(() => {
      const link = document.querySelector("a.btn_logout");
      if (!link) return false;
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      return true;
    })()`);
    if (!clicked) throw new ApprovalError("FORM_CHANGED", "그룹웨어 로그아웃 버튼을 찾지 못했습니다.");
    await page.waitFor(`location.pathname.includes("/login/") || !!document.querySelector("#userId")`, 15_000);
  }
  return !(await isLoggedIn(page));
}
