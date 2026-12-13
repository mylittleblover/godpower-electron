"use strict";
const {
  app,
  Menu,
  protocol,
  session,
  globalShortcut,
  Tray,
  nativeImage,
} = require("electron");
const { Windows } = require("./desktop/windows.cjs");
const { isAutostartLaunch } = require("./desktop/autostart.cjs");
const {
  verifyHtmlWithBuffer,
  installProtocol,
} = require("./desktop/protocol.cjs");
protocol.registerSchemesAsPrivileged([
  {
    scheme: "classroom",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);
let windows, tray;
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => windows?.showMain());
  app
    .whenReady()
    .then(async () => {
      let verified = verifyHtmlWithBuffer(__dirname);
      const verifiedBuild = verified.info;
      installProtocol(protocol, __dirname, { initialHtml: verified.html });
      verified = null;
      session.defaultSession.setPermissionRequestHandler(
        (_wc, _permission, callback) => callback(false),
      );
      session.defaultSession.setPermissionCheckHandler(() => false);
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
        (_details, callback) => callback({ cancel: true }),
      );
      // Development probes must never hydrate or overwrite the user's real
      // Documents/GodPower classroom file, even with an isolated userData dir.
      if (!app.isPackaged && process.argv.some((arg) =>
        arg.startsWith("--smoke-test=") || arg.startsWith("--desktop-test="))) {
        const testDocuments = require("node:path").join(app.getPath("userData"), "test-documents");
        require("node:fs").mkdirSync(testDocuments, { recursive: true });
        app.setPath("documents", testDocuments);
      }
      windows = new Windows(__dirname, {
        verifiedBuild,
        autostartLaunch: isAutostartLaunch(process.argv),
      });
      windows.reconcileAutostart();
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          {
            label: "课堂",
            submenu: [
              {
                label: "打开点名悬浮窗",
                accelerator: "Control+Shift+P",
                click: () => windows.openPicker(),
              },
              { label: "显示主窗口", click: () => windows.showMain() },
              { label: "跳过全屏演出", click: () => windows.closeEffect() },
              { type: "separator" },
              { role: "quit" },
            ],
          },
          { role: "editMenu" },
          {
            label: "视图",
            submenu: [
              { role: "reload" },
              { role: "resetZoom" },
              { role: "zoomIn" },
              { role: "zoomOut" },
              { role: "togglefullscreen" },
              ...(!app.isPackaged ? [{ role: "toggleDevTools" }] : []),
            ],
          },
        ]),
      );
      windows.shortcutAvailable = globalShortcut.register(
        "Control+Shift+P",
        () => windows.openPicker(),
      );
      const main = windows.createMain();
      // Use the bundled application icon, never a remote resource.
      const traySupported =
        process.platform !== "linux" ||
        !!process.env.DISPLAY ||
        !!process.env.WAYLAND_DISPLAY;
      if (traySupported) {
        const path = require("node:path");
        const { branding } = require("./desktop/theme.cjs");
        const trayIcons = new Map();
        const getTrayIcon = (relPath) => {
          let img = trayIcons.get(relPath);
          if (!img) {
            img = nativeImage.createFromPath(path.join(__dirname, relPath));
            if (!img.isEmpty()) trayIcons.set(relPath, img);
          }
          return img;
        };
        const initialBrand = branding(windows.broker.snapshot?.theme);
        const initialIcon = getTrayIcon(initialBrand.icon);
        tray = new Tray(
          initialIcon.isEmpty()
            ? nativeImage.createFromDataURL(
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
              )
            : initialIcon,
        );
        tray.setToolTip(`${initialBrand.title} · 课堂后台运行`);
        const syncTrayMenu = () => {
          const auto = windows.getAutostartStatus();
          tray.setContextMenu(
            Menu.buildFromTemplate([
              { label: "显示主窗口", click: () => windows.showMain() },
              { label: "点名悬浮图标", click: () => windows.openPicker() },
              { type: "separator" },
              {
                label: "开机自动启动（静默悬浮球）",
                type: "checkbox",
                checked: Boolean(auto.enabled),
                enabled: Boolean(auto.supported),
                click: (menuItem) => {
                  windows.setAutostart(Boolean(menuItem.checked));
                },
              },
              { type: "separator" },
              { label: "彻底退出", click: () => app.quit() },
            ]),
          );
        };
        syncTrayMenu();
        windows.onAutostartChange = () => syncTrayMenu();
        tray.on("double-click", () => windows.showMain());
        windows.onThemeChange = (brand) => {
          const icon = getTrayIcon(brand.icon);
          if (!icon.isEmpty()) tray.setImage(icon);
          tray.setToolTip(`${brand.title} · 课堂后台运行`);
        };
      }
      app.on("activate", () => windows.showMain());
      if (!app.isPackaged) {
        const smoke = process.argv.find((a) => a.startsWith("--smoke-test="));
        const test = process.argv.find((a) => a.startsWith("--desktop-test="));
        if (smoke || test) {
          await new Promise((r) => main.webContents.once("did-finish-load", r));
          if (smoke)
            await require("./desktop/smoke-probe.cjs").runSmokeProbe(
              main,
              smoke.slice(13),
            );
          else
            await require("./desktop/test-probe.cjs").run(
              windows,
              test.slice(15),
            );
        }
      }
    })
    .catch((error) => {
      console.error(error);
      app.exit(1);
    });
  app.on("window-all-closed", () => {
    if (windows?.quitting) app.quit();
  });
  app.on("will-quit", () => globalShortcut.unregisterAll());
}
