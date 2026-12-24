import { app, BrowserWindow, ipcMain, dialog, safeStorage } from "electron";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { loadConfig } from "./config.js";
import type { StreamEvent, SubmitResult, WorkflowResponseResult } from "../src/types.js";
import { createAgentBackend } from "./agentBackend.js";
import { createRemoteBackend, parseClientConfig } from "./remoteClient.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (!app.isPackaged) loadConfig(path.join(__dirname, ".."));

const isDev = !app.isPackaged && process.env.NODE_ENV === "development";
const PRODUCT_NAME = "케찹이";
app.setName(PRODUCT_NAME);

let mainWindow: BrowserWindow | null = null;

type BackendHost = {
  init: () => Promise<unknown>;
  submit: (input: string) => Promise<SubmitResult>;
  respondWorkflow: (input: unknown) => Promise<WorkflowResponseResult>;
  close: () => Promise<void> | void;
};

const broadcast = (event: StreamEvent) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("agent:stream", event);
  }
};

let backend: BackendHost | undefined;

async function connect() {
  const file = process.env.KETCHUPE_CLIENT_CONFIG?.trim();
  const url = process.env.KETCHUPE_SERVER_URL?.trim();
  if (isDev && !file && !url && !process.argv.includes("--remote")) {
    const build = createHash("sha256").update(await readFile(__filename)).digest("hex").slice(0, 12);
    console.info("[electron] local", app.getVersion(), build);
    process.env.KETCHUPE_LOCAL_BUILD = build;
    const local = createAgentBackend(broadcast, path.join(app.getAppPath(), "private", "logs"), { profile: "local-dev" });
    await local.init();
    return local;
  }
  const saved = path.join(app.getPath("userData"), "connection.bin");
  let reset = process.argv.includes("--setup");
  while (true) {
    try {
      let address = url;
      let text: string | undefined;
      let persist = false;
      if (!reset && file && url) text = await readFile(file, "utf8");
      else if (!reset && !file && !url) {
        const data = await readFile(saved).catch((err) => {
          if (err.code !== "ENOENT") throw err;
        });
        if (data) ({ address, text } = JSON.parse(safeStorage.decryptString(data)));
      }
      if (!text || !address) {
        const selected = await dialog.showOpenDialog({ title: "케찹이 사용자 인증 파일 선택", properties: ["openFile"], filters: [{ name: "KetchupE", extensions: ["ketchup"] }] });
        if (selected.canceled) return;
        text = await readFile(selected.filePaths[0], "utf8");
        const input = new BrowserWindow({ width: 450, height: 215, autoHideMenuBar: true, title: PRODUCT_NAME,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
        try {
          await input.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(
            '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;"><style>body{margin:30px;font:16px system-ui}input,button{font:inherit;padding:8px;margin-top:16px}input{width:260px}</style><form>케찹이 서버 주소 (HTTPS)<br><input required autofocus placeholder="서버 IP:8443"><button>연결</button></form>'));
          const value: string = await input.webContents.executeJavaScript('new Promise(resolve => document.querySelector("form").onsubmit = e => {e.preventDefault();resolve(document.querySelector("input").value.trim())})');
          address = value.startsWith("https://") ? value : "https://" + value;
          persist = true;
        } finally {
          if (!input.isDestroyed()) input.destroy();
        }
      }
      const unlock = new BrowserWindow({ width: 420, height: 190, autoHideMenuBar: true, title: PRODUCT_NAME,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      let password: string;
      try {
        await unlock.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(
          '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;"><style>body{margin:25px;font:16px system-ui}input,button{font:inherit;padding:8px;margin-top:12px}</style><form>인증 파일 비밀번호<br><input type="password" required autofocus><button>잠금 해제</button></form>'));
        password = await unlock.webContents.executeJavaScript('new Promise(resolve => document.querySelector("form").onsubmit = e => {e.preventDefault();resolve(document.querySelector("input").value)})');
      } finally {
        if (!unlock.isDestroyed()) unlock.destroy();
      }
      const remote = createRemoteBackend(broadcast, parseClientConfig(text, address, password));
      try {
        await remote.init();
        if (persist) await writeFile(saved, safeStorage.encryptString(JSON.stringify({ address, text })), { mode: 0o600 });
        return remote;
      } catch (error) {
        await remote.close();
        throw error;
      }
    } catch {
      const choice = await dialog.showMessageBox({ type: "error", message: "서버 연결 실패. 주소, 인증 파일, 비밀번호 및 네트워크를 확인하세요.", buttons: ["다시 설정", "종료"], cancelId: 1 });
      if (choice.response !== 0) return;
      reset = true;
    }
  }
}

// ─── Window ─────────────────────────────────────────────────────────────────
function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    return;
  }

  const preloadPath = path.join(app.getAppPath(), "dist-electron", "preload.js");

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: path.join(app.getAppPath(), "electron", "assets", "icon.png"),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  if (isDev) {
    mainWindow.loadURL("http://localhost:5173");
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }

  const indexFileUrl = pathToFileURL(path.join(__dirname, "../dist/index.html"));

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (isDev) return;
    try {
      const target = new URL(url);
      const isSameDoc =
        target.protocol === "file:" &&
        target.pathname === indexFileUrl.pathname;
      if (!isSameDoc) {
        event.preventDefault();
        console.warn("[navigation] blocked unexpected navigation to", url);
      }
    } catch (error) {
      event.preventDefault();
      console.warn("[navigation] blocked invalid url:", url, error);
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

// Later launches focus the existing app instead of opening a second session.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  backend = await connect();
  if (!backend) return app.quit();

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (backend && process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  void backend?.close();
});

ipcMain.handle("agent:submit", async (_event, input: string) => backend?.submit(input));
ipcMain.handle("workflow:respond", async (_event, input: unknown) => backend?.respondWorkflow(input));
