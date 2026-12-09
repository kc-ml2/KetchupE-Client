// Desktop service connections are bundled from services.config.yaml; no .env is loaded into the main process.
import {
  app,
  type IpcMainInvokeEvent,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  dialog,
  Notification,
  type MessageBoxOptions,
} from "electron";
import { IpcScope } from "./ipc/ipcScope.ts";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import electronUpdater from "electron-updater";
const { autoUpdater } = electronUpdater;
import { registerAgentHandlers } from "./ipc/agentHandlers.ts";
import { registerWorkSourceHandlers } from "./ipc/workSourceHandlers.ts";
import { startAgentRuntime, type AgentRuntime } from "./agent/runtime.ts";
import { validateConfiguredModels } from "./agent/validateModels.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isDev = process.env.NODE_ENV === "development";
const PRODUCT_NAME = "케찹이";
const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

app.setName(PRODUCT_NAME);

let mainWindow: BrowserWindow | null = null;
let agentRuntime: AgentRuntime | null = null;
let stoppingRuntime: Promise<void> | undefined;
let scope: IpcScope | null = null;
let tray: Tray | null = null;
let appIconPath: string | undefined;
let isQuitting = false;
let hasShownUpdateDialog = false;
let updateCheckInterval: ReturnType<typeof setInterval> | undefined;
let isCheckingForUpdate = false;
let isDownloadingUpdate = false;
let hasDownloadedUpdate = false;

const getIconFileNames = () =>
  process.platform === "win32" ? ["icon.ico", "icon.png"] : ["icon.png"];

const resolveIconPath = (): string | undefined => {
  const iconRoots = [
    process.resourcesPath,
    path.join(app.getAppPath(), "electron", "assets"),
    path.join(process.cwd(), "electron", "assets"),
    path.join(__dirname, "assets"),
  ];

  for (const root of iconRoots) {
    for (const fileName of getIconFileNames()) {
      const candidate = path.join(root, fileName);
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  return undefined;
};

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    return;
  }

  const preloadPath = path.join(
    app.getAppPath(),
    "dist-electron",
    "preload.js",
  );

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: appIconPath,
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

  // 앱이 웹 URL(/chatbot 등)로 이동하려 할 때 Electron이 그 경로를
  // 로컬 파일(file:///C:/chatbot)로 해석해 JS/CSS 로드를 깨뜨리는 것을 방지.
  // 프로덕션에서는 index.html + HashRouter(#/chatbot)만 허용한다.
  const indexFileUrl = pathToFileURL(
    path.join(__dirname, "../dist/index.html"),
  );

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

  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function createTray() {
  const trayIcon = appIconPath
    ? nativeImage
        .createFromPath(appIconPath)
        .resize({ width: 18, height: 18, quality: "best" })
    : nativeImage.createEmpty();

  if (process.platform === "darwin") {
    trayIcon.setTemplateImage(true);
  }

  tray = new Tray(trayIcon);
  tray.setToolTip(PRODUCT_NAME);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "열기",
      click: () => {
        if (mainWindow) {
          mainWindow.show();
        } else {
          createWindow();
        }
      },
    },
    {
      label: "종료",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);

  if (process.platform !== "darwin") {
    tray.on("click", () => {
      if (mainWindow) {
        if (mainWindow.isVisible()) {
          mainWindow.hide();
        } else {
          mainWindow.show();
        }
      } else {
        createWindow();
      }
    });
  }
}

// Packaged builds have no visible console, so updater output goes to <logs>/updater.log for support.
function updaterLog(level: string, args: unknown[]) {
  const line = `${new Date().toISOString()} [${level}] ${args.map((arg) => (arg instanceof Error ? arg.stack ?? arg.message : typeof arg === "string" ? arg : JSON.stringify(arg))).join(" ")}\n`;
  (level === "error" ? console.error : console.log)(line.trimEnd());
  try {
    fs.mkdirSync(app.getPath("logs"), { recursive: true });
    fs.appendFileSync(path.join(app.getPath("logs"), "updater.log"), line);
  } catch {
    // Logging must never break updates.
  }
}

function setupAutoUpdater() {
  if (isDev) return;

  autoUpdater.logger = {
    info: (...args: unknown[]) => updaterLog("info", args),
    warn: (...args: unknown[]) => updaterLog("warn", args),
    error: (...args: unknown[]) => updaterLog("error", args),
    debug: () => undefined,
  };
  updaterLog("info", [`current version ${app.getVersion()}`]);
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("update-available", (info) => {
    isDownloadingUpdate = true;
    if (Notification.isSupported()) {
      new Notification({
        title: PRODUCT_NAME,
        body: `새 버전 ${info.version}을 다운로드하는 중입니다. 완료되면 재시작 안내가 표시됩니다.`,
      }).show();
    }
  });

  autoUpdater.on("update-not-available", () => {
    isDownloadingUpdate = false;
  });

  autoUpdater.on("error", (error) => {
    isDownloadingUpdate = false;
    updaterLog("error", ["update failed:", error]);
  });

  autoUpdater.on("update-downloaded", async () => {
    isDownloadingUpdate = false;
    hasDownloadedUpdate = true;
    if (hasShownUpdateDialog) return;
    hasShownUpdateDialog = true;

    const targetWindow =
      mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const dialogOptions: MessageBoxOptions = {
      type: "info",
      buttons: ["지금 재시작", "나중에"],
      defaultId: 0,
      cancelId: 1,
      title: "업데이트 준비 완료",
      message: "새 버전이 다운로드되었습니다.",
      detail: "지금 재시작하면 최신 버전으로 업데이트됩니다.",
    };
    const { response } = targetWindow
      ? await dialog.showMessageBox(targetWindow, dialogOptions)
      : await dialog.showMessageBox(dialogOptions);

    hasShownUpdateDialog = false;

    if (response === 0) {
      isQuitting = true;
      autoUpdater.quitAndInstall();
    }
  });

  checkForUpdates("startup");
  startPeriodicUpdateChecks();
}

function checkForUpdates(reason: "startup" | "scheduled") {
  if (isCheckingForUpdate || isDownloadingUpdate || hasDownloadedUpdate) {
    updaterLog("info", [`skipped ${reason} update check`]);
    return;
  }

  isCheckingForUpdate = true;
  autoUpdater
    .checkForUpdatesAndNotify()
    .catch((error) => {
      updaterLog("error", [`${reason} check failed:`, error]);
    })
    .finally(() => {
      isCheckingForUpdate = false;
    });
}

function startPeriodicUpdateChecks() {
  stopPeriodicUpdateChecks();
  updateCheckInterval = setInterval(() => {
    checkForUpdates("scheduled");
  }, UPDATE_CHECK_INTERVAL_MS);
}

function stopPeriodicUpdateChecks() {
  if (!updateCheckInterval) return;
  clearInterval(updateCheckInterval);
  updateCheckInterval = undefined;
}

// One process per userData: two instances would share the local SQLite database and runtime.
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.exit(0);
app.on("second-instance", () => { if (app.isReady()) createWindow(); });

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  appIconPath = resolveIconPath();
  if (process.platform === "darwin" && appIconPath) {
    app.dock?.setIcon(appIconPath);
  }

  try {
    await startLocalAgent();
  } catch (error) {
    dialog.showErrorBox("서비스 설정 오류", error instanceof Error ? error.message : String(error));
    app.exit(1);
    return;
  }
  createWindow();
  createTray();
  setupAutoUpdater();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else if (mainWindow) {
      mainWindow.show();
    }
  });
});

const broadcast = (channel: string, payload?: unknown) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload);
  }
};

function trustedSender(event: IpcMainInvokeEvent): boolean {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) return false;
  const url = event.senderFrame?.url ?? "";
  try {
    const parsed = new URL(url);
    return isDev ? parsed.origin === "http://localhost:5173" : parsed.protocol === "file:" && parsed.pathname === new URL(pathToFileURL(path.join(__dirname, "../dist/index.html")).href).pathname;
  } catch { return false; }
}

function stopLocalAgent(): Promise<void> {
  if (stoppingRuntime) return stoppingRuntime;
  const runtime = agentRuntime;
  const previousScope = scope;
  previousScope?.block();
  runtime?.quiesce();
  stoppingRuntime = (async () => {
    await previousScope?.close();
    await runtime?.stop();
    agentRuntime = null;
    scope = null;
    stoppingRuntime = undefined;
  })();
  return stoppingRuntime;
}

async function startLocalAgent() {
  if (agentRuntime || scope) throw new Error("Local agent is already active");
  const root = app.getPath("userData");
  await validateConfiguredModels();
  const currentScope = new IpcScope(trustedSender);
  agentRuntime = startAgentRuntime({
    privateRoot: root,
    userData: path.join(root, "local"),
    workerDir: __dirname,
    appVersion: app.getVersion(),
    emitAgentEvent: (event) => broadcast("agent:event", event),
  });
  scope = currentScope;
  registerAgentHandlers(agentRuntime, currentScope.handle, currentScope.assertActive);
  registerWorkSourceHandlers(agentRuntime, path.join(__dirname, "workbook.worker.js"), currentScope.handle, currentScope.assertActive);
}

app.on("window-all-closed", () => {
  // Keep running in tray
});

let shutdownStarted = false;
app.on("before-quit", (event) => {
  isQuitting = true;
  stopPeriodicUpdateChecks();
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  // Local runtime shutdown drains IPC and workers; app data stays on disk.
  scope?.block();
  // An open native dialog can block the drain; never let it keep the app from quitting.
  // SQLite and the telemetry outbox are durable across an abrupt exit.
  void Promise.race([stopLocalAgent(), new Promise((resolve) => setTimeout(resolve, 10_000))])
    .finally(() => app.exit());
});
