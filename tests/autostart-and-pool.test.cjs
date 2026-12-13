"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  AUTOSTART_ARG,
  isAutostartLaunch,
  resolveLaunchTarget,
  getAutostartStatus,
  setAutostartEnabled,
  reconcileAutostartPath,
} = require("../desktop/autostart.cjs");

test("autostart detects --autostart argv and prefers PORTABLE_EXECUTABLE_FILE over execPath", () => {
  assert.equal(isAutostartLaunch(["app.exe"]), false);
  assert.equal(isAutostartLaunch(["app.exe", AUTOSTART_ARG]), true);

  const portablePath = path.resolve("D:/Classroom/GodPower-portable.exe");
  const portableTarget = resolveLaunchTarget({
    execPath: path.resolve("C:/Temp/extracted/app.exe"),
    env: { PORTABLE_EXECUTABLE_FILE: portablePath },
  });
  assert.equal(portableTarget.portable, true);
  assert.equal(portableTarget.path, portablePath);
  assert.deepEqual(portableTarget.args, [AUTOSTART_ARG]);

  const installedPath = path.resolve("C:/Program Files/GodPower/GodPower.exe");
  const installedTarget = resolveLaunchTarget({
    execPath: installedPath,
    env: {},
  });
  assert.equal(installedTarget.portable, false);
  assert.equal(installedTarget.path, installedPath);
});

test("setAutostartEnabled verifies writeback and reports OS/antivirus blocks honestly", () => {
  let state = { openAtLogin: false, path: "", args: [] };
  const mockApp = {
    getLoginItemSettings(query) {
      return {
        openAtLogin:
          state.openAtLogin &&
          (!query?.path || query.path === state.path),
      };
    },
    setLoginItemSettings(opts) {
      state = {
        openAtLogin: Boolean(opts.openAtLogin),
        path: opts.path || "",
        args: opts.args || [],
      };
    },
  };
  const exe = path.resolve("C:/Program Files/GodPower/GodPower.exe");
  const enabled = setAutostartEnabled(true, {
    app: mockApp,
    execPath: exe,
    env: {},
    platform: "win32",
  });
  assert.equal(enabled.ok, true);
  assert.equal(enabled.enabled, true);
  assert.equal(
    getAutostartStatus({ app: mockApp, execPath: exe, env: {}, platform: "win32" })
      .enabled,
    true,
  );

  // Simulate moving portable executable to a new folder: reconcile refreshes path.
  const movedPortable = path.resolve("E:/USB/GodPower-portable.exe");
  const reconciled = reconcileAutostartPath({
    desiredEnabled: true,
    app: mockApp,
    execPath: exe,
    env: { PORTABLE_EXECUTABLE_FILE: movedPortable },
    platform: "win32",
  });
  assert.equal(reconciled.ok, true);
  assert.equal(reconciled.reconciled, true);
  assert.equal(state.path, movedPortable);

  // Simulate antivirus blocking writes.
  const blockedApp = {
    getLoginItemSettings: () => ({ openAtLogin: false }),
    setLoginItemSettings: () => {},
  };
  const blocked = setAutostartEnabled(true, {
    app: blockedApp,
    execPath: exe,
    env: {},
    platform: "win32",
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.enabled, false);
  assert.match(blocked.error, /拦截/);
});

test("pooled effect overlay wiring preserves reset hook and screen-saver stacking", () => {
  const windowsSrc = fs.readFileSync(
    path.join(__dirname, "../desktop/windows.cjs"),
    "utf8",
  );
  const effectSrc = fs.readFileSync(
    path.join(__dirname, "../renderer/effect.js"),
    "utf8",
  );
  assert.match(windowsSrc, /warmEffectPool\(\)/);
  assert.match(windowsSrc, /acquireEffectWindow\(/);
  assert.match(windowsSrc, /gp:effect-reset/);
  assert.match(effectSrc, /function resetStage\(\)/);
  assert.match(effectSrc, /api\.onReset\?\.\(resetStage\)/);
});
