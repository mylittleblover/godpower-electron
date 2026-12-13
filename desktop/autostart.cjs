"use strict";
const path = require("node:path");

const AUTOSTART_ARG = "--autostart";

function isAutostartLaunch(argv = process.argv) {
  return Array.isArray(argv) && argv.includes(AUTOSTART_ARG);
}

function resolveLaunchTarget({
  execPath = process.execPath,
  env = process.env,
} = {}) {
  const portablePath =
    typeof env?.PORTABLE_EXECUTABLE_FILE === "string"
      ? env.PORTABLE_EXECUTABLE_FILE.trim()
      : "";
  if (portablePath && path.isAbsolute(portablePath)) {
    return {
      path: portablePath,
      args: [AUTOSTART_ARG],
      portable: true,
    };
  }
  const resolved = typeof execPath === "string" ? execPath.trim() : "";
  return {
    path: resolved,
    args: [AUTOSTART_ARG],
    portable: false,
  };
}

function isAutostartSupported({
  app,
  platform = process.platform,
} = {}) {
  return (
    (platform === "win32" || platform === "darwin") &&
    typeof app?.getLoginItemSettings === "function" &&
    typeof app?.setLoginItemSettings === "function"
  );
}

function getAutostartStatus({
  app,
  execPath = process.execPath,
  env = process.env,
  platform = process.platform,
} = {}) {
  const target = resolveLaunchTarget({ execPath, env });
  const supported = isAutostartSupported({ app, platform });
  if (!supported) {
    return {
      supported: false,
      enabled: false,
      portable: target.portable,
      path: target.path,
    };
  }
  try {
    const query =
      platform === "win32"
        ? { path: target.path, args: target.args }
        : undefined;
    const settings = app.getLoginItemSettings(query);
    return {
      supported: true,
      enabled: Boolean(settings?.openAtLogin),
      portable: target.portable,
      path: target.path,
    };
  } catch (error) {
    return {
      supported: true,
      enabled: false,
      portable: target.portable,
      path: target.path,
      error: String(error?.message || error),
    };
  }
}

function setAutostartEnabled(
  enabled,
  {
    app,
    execPath = process.execPath,
    env = process.env,
    platform = process.platform,
  } = {},
) {
  const want = Boolean(enabled);
  const target = resolveLaunchTarget({ execPath, env });
  const supported = isAutostartSupported({ app, platform });
  if (!supported) {
    return {
      ok: false,
      supported: false,
      enabled: false,
      portable: target.portable,
      path: target.path,
      error: "当前系统不支持自动配置开机启动",
    };
  }
  if (platform === "win32" && !target.path) {
    return {
      ok: false,
      supported: true,
      enabled: false,
      portable: target.portable,
      path: "",
      error: "无法定位程序启动路径",
    };
  }
  try {
    const options =
      platform === "win32"
        ? {
            openAtLogin: want,
            path: target.path,
            args: target.args,
          }
        : {
            openAtLogin: want,
            openAsHidden: want,
            args: target.args,
          };
    app.setLoginItemSettings(options);
    const verified = getAutostartStatus({ app, execPath, env, platform });
    if (verified.enabled !== want) {
      return {
        ok: false,
        ...verified,
        error: "系统或安全软件拦截了开机启动修改，请在安全软件放行后重试",
      };
    }
    return { ok: true, ...verified };
  } catch (error) {
    const verified = getAutostartStatus({ app, execPath, env, platform });
    return {
      ok: false,
      ...verified,
      error: String(error?.message || error),
    };
  }
}

function reconcileAutostartPath({
  desiredEnabled = false,
  app,
  execPath = process.execPath,
  env = process.env,
  platform = process.platform,
} = {}) {
  const current = getAutostartStatus({ app, execPath, env, platform });
  if (!current.supported) return { ok: true, reconciled: false, ...current };
  if (desiredEnabled && !current.enabled) {
    const applied = setAutostartEnabled(true, { app, execPath, env, platform });
    return { ...applied, reconciled: applied.ok };
  }
  return { ok: true, reconciled: false, ...current };
}

module.exports = {
  AUTOSTART_ARG,
  isAutostartLaunch,
  resolveLaunchTarget,
  isAutostartSupported,
  getAutostartStatus,
  setAutostartEnabled,
  reconcileAutostartPath,
};
