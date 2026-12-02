const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  validateCommand,
  authorize,
  sanitizeSnapshot,
  sanitizeItemFx,
} = require("../desktop/contracts.cjs");
const { Broker } = require("../desktop/broker.cjs");
const { visibleBounds } = require("../desktop/window-state.cjs");
test("reject unknown commands, arbitrary IPC, invalid scores and modes", () => {
  for (const action of ["eval", "openFile", "shell"])
    assert.throws(() => validateCommand(action, {}));
  assert.throws(() => validateCommand("mode", { mode: "other" }));
  assert.throws(() =>
    validateCommand("score", { delta: Infinity, resultId: "x" }),
  );
  assert.throws(() => validateCommand("start", { node: "x" }));
  assert.deepEqual(
    validateCommand("score", { delta: -5, resultId: "pick-1" }),
    { delta: -5, resultId: "pick-1" },
  );
});
test("authorize exact webContents, main frame and URL", () => {
  const frame = { url: "classroom://picker/index.html" },
    wc = { mainFrame: frame },
    win = { webContents: wc, isDestroyed: () => false };
  assert.equal(
    authorize({ sender: wc, senderFrame: frame }, win, frame.url),
    true,
  );
  assert.equal(
    authorize({ sender: wc, senderFrame: { url: frame.url } }, win, frame.url),
    false,
  );
  assert.equal(
    authorize(
      { sender: wc, senderFrame: frame },
      win,
      "classroom://app/index.html",
    ),
    false,
  );
});
test("snapshot rejects malformed payload, oversized arrays and injected result data", () => {
  assert.throws(() => sanitizeSnapshot({ groups: Array(1001).fill({}) }));
  assert.throws(() =>
    sanitizeSnapshot({ phase: "revealed", result: { name: "x" } }),
  );
});
function command(b, id = 1, action = "start", payload = {}) {
  return b.command(
    { id: `request-${id}`, seq: id, epoch: b.epoch, action, payload },
    7,
  );
}
test("concurrent replay dispatches once; changed payload cannot reuse id", async () => {
  const sent = [];
  const b = new Broker((m) => sent.push(m));
  b.ready = true;
  const one = command(b);
  const two = command(b);
  assert.equal(sent.length, 1);
  assert.equal((await command(b, 1, "stop")).error, "REQUEST_CONFLICT");
  b.reply({ id: sent[0].id, result: { ok: true } });
  assert.deepEqual(await one, await two);
  b.reset();
});
test("reload rejects pending score without replay; stale epochs rejected", async () => {
  const sent = [];
  const b = new Broker((m) => sent.push(m));
  b.ready = true;
  const p = command(b);
  const epoch = b.epoch;
  b.reset();
  assert.equal((await p).error, "MAIN_UNAVAILABLE");
  assert.equal(
    (
      await b.command(
        { id: "old", seq: 2, epoch, action: "start", payload: {} },
        7,
      )
    ).error,
    "STALE_EPOCH",
  );
  assert.equal(sent.length, 1);
});
test("timeout fails once and ignores late acknowledgement", async () => {
  const sent = [];
  const b = new Broker((m) => sent.push(m), { timeout: 10 });
  b.ready = true;
  const r = await command(b);
  assert.equal(r.error, "COMMAND_TIMEOUT");
  assert.equal(b.reply({ id: sent[0].id, result: { ok: true } }), false);
  b.reset();
});
test("closed secondary window cleanup cancels receipts and cannot replay later", async () => {
  const b = new Broker(() => {});
  b.ready = true;
  const p = command(b);
  b.dropClient(7);
  assert.equal((await p).error, "CLIENT_CLOSED");
  b.reset();
});
test("removed displays and oversized saved windows are clamped into visible work area", () => {
  const area = { x: 1920, y: 0, width: 1920, height: 1080 };
  const r = visibleBounds(
    { x: -5000, y: 6000, width: 4000, height: 4000 },
    [{ id: 2, workArea: area }],
    2,
  );
  assert.ok(r.x >= area.x && r.y >= area.y);
  assert.ok(r.x + r.width <= area.x + area.width);
  assert.ok(r.y + r.height <= area.y + area.height);
});
test("window preferences survive a new store instance and malformed files fall back safely", () => {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const { WindowState } = require("../desktop/window-state.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-window-state-")),
    file = path.join(dir, "state.json");
  try {
    const s = new WindowState(file);
    assert.equal(
      s.update({
        alwaysOnTop: false,
        effectsEnabled: false,
        displayId: 2,
        pickerBounds: { x: 20, y: 40, width: 480, height: 760 },
      }),
      true,
    );
    const restored = new WindowState(file);
    assert.equal(restored.value.alwaysOnTop, false);
    assert.equal(restored.value.displayId, 2);
    assert.equal(restored.value.pickerBounds.width, 480);
    fs.writeFileSync(file, "broken json");
    assert.equal(new WindowState(file).value.alwaysOnTop, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("ordinary dialogs have no native window transport or cloned renderer", () => {
  const fs=require("node:fs");
  assert.ok(!fs.readFileSync("desktop/windows.cjs","utf8").includes("DetachedWindows"));
  assert.ok(!fs.readFileSync("preload/desktop.cjs","utf8").includes("gp:dialogs"));
  assert.ok(!fs.existsSync("renderer/window.js"));
});
test("bundled HTML verifies SHA-256 and rejects any changed byte", () => {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path"),
    crypto = require("node:crypto");
  const { verifyHtml } = require("../desktop/protocol.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-bundle-"));
  fs.mkdirSync(path.join(dir, "resources"));
  const html = "<html>offline</html>",
    info = {
      sourceCommit: "a".repeat(40),
      htmlSha256: crypto.createHash("sha256").update(html).digest("hex"),
      htmlBytes: Buffer.byteLength(html),
    };
  try {
    fs.writeFileSync(path.join(dir, "resources/index.html"), html);
    fs.writeFileSync(
      path.join(dir, "resources/BUILD_INFO.json"),
      JSON.stringify(info),
    );
    assert.deepEqual(verifyHtml(dir), info);
    fs.appendFileSync(path.join(dir, "resources/index.html"), "!");
    assert.throws(() => verifyHtml(dir), /integrity/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("valid snapshots strip private state and preserve display data without HTML interpretation", () => {
  const dto = sanitizeSnapshot({
    protocolVersion: 1,
    phase: "idle",
    mode: "individual",
    groups: [
      {
        id: 1,
        name: "<script>甲</script>",
        color: "javascript:alert(1)",
        members: 2,
        score: 8,
      },
    ],
    slots: [1, 2, 5, -1, -2, -5],
    history: [],
    preview: {},
    adminPin: "private",
    effects: { enabled: true },
  });
  assert.equal(dto.adminPin, undefined);
  assert.equal(dto.groups[0].color, "#0f766e");
  assert.equal(dto.groups[0].name, "<script>甲</script>");
});
test("snapshot sanitizer accepts only bounded local WebP reveal thumbnails", () => {
  const snapshot = {
    protocolVersion: 1,
    phase: "revealed",
    mode: "individual",
    groups: [{ id: 1, name: "第一组", color: "#123456", members: 1, score: 0 }],
    result: {
      id: "r1", mode: "individual", groupId: 1, groupName: "第一组", groupNo: 1,
      color: "#123456", score: 0, name: "甲", number: null,
      avatarDataUrl: "data:image/webp;base64,QUJD",
    },
    slots: [1, 2, 3, -1, -2, -3],
    history: [],
  };
  assert.equal(sanitizeSnapshot(snapshot).result.avatarDataUrl, "data:image/webp;base64,QUJD");
  assert.equal(sanitizeSnapshot({ ...snapshot, result: { ...snapshot.result, avatarDataUrl: "data:image/svg+xml,<svg/>" } }).result.avatarDataUrl, "");
  assert.equal(sanitizeSnapshot({ ...snapshot, result: { ...snapshot.result, avatarDataUrl: "data:image/webp;base64," + "A".repeat(180_000) } }).result.avatarDataUrl, "");
});
test("Escape ownership survives duplicate readiness and is released exactly once", () => {
  const { EscapeLease } = require("../desktop/escape-lease.cjs");
  let registered = false,
    calls = 0,
    released = 0;
  const shortcut = {
    register() {
      calls++;
      if (registered) return false;
      registered = true;
      return true;
    },
    unregister() {
      released++;
      registered = false;
    },
  };
  const lease = new EscapeLease(shortcut);
  lease.acquire(() => {});
  lease.acquire(() => {});
  assert.equal(calls, 1);
  lease.release();
  lease.release();
  assert.equal(registered, false);
  assert.equal(released, 1);
});
test("floating launcher is validated as its own command family", () => {
  assert.deepEqual(validateCommand("handSelect", { groupId: 3 }), {
    groupId: 3,
  });
  assert.deepEqual(
    validateCommand("handJudge", {
      groupId: 3,
      selectionId: "hand-1",
      correct: true,
    }),
    { groupId: 3, selectionId: "hand-1", correct: true },
  );
  assert.deepEqual(
    validateCommand("handScore", {
      groupId: 3,
      selectionId: "hand-1",
      delta: -2,
    }),
    { groupId: 3, selectionId: "hand-1", delta: -2 },
  );
  assert.deepEqual(
    validateCommand("handDraw", { groupId: 3, selectionId: "hand-1" }),
    { groupId: 3, selectionId: "hand-1" },
  );
  assert.throws(() =>
    validateCommand("handJudge", { groupId: 3, selectionId: "hand-1" }),
  );
  assert.throws(() =>
    validateCommand("handScore", {
      groupId: 3,
      selectionId: "hand-1",
      delta: 0,
    }),
  );
  assert.throws(() =>
    validateCommand("handDraw", { groupId: 3, selectionId: "hand-1", extra: 1 }),
  );
  assert.throws(() => validateCommand("handSelect", { groupId: 1.5 }));
});
test("snapshots carry a bounded hand DTO and drop unknown group selections", () => {
  const base = {
    protocolVersion: 1,
    phase: "idle",
    mode: "group",
    groups: [{ id: 1, name: "第一组", color: "#123456", members: 2, score: 4 }],
    slots: [1, 2, 5, -1, -2, -5],
    history: [],
  };
  assert.deepEqual(sanitizeSnapshot(base).hand, {
    selectionId: null,
    groupId: null,
    correct: null,
    phase: "CLOSED",
    rewardComplete: false,
    motionEnabled: true,
    avatarDataUrl: "",
    canScore: false,
    itemRewarded: false,
    busy: false,
    inventoryCount: 0,
    canDraw: false,
    canUse: false,
    mainItemName: "",
    itemName: "",
    itemIcon: "",
  });
  const hand = sanitizeSnapshot({
    ...base,
    hand: {
      selectionId: "hand-9",
      groupId: 1,
      correct: true,
      itemRewarded: false,
      busy: true,
      inventoryCount: 2,
      canDraw: true,
      canUse: true,
      mainItemName: "蘑菇",
      itemName: "金币",
      secret: "x",
    },
  }).hand;
  assert.deepEqual(hand, {
    selectionId: "hand-9",
    groupId: 1,
    correct: true,
    phase: "REWARD_CHOICE",
    rewardComplete: false,
    motionEnabled: true,
    avatarDataUrl: "",
    canScore: true,
    itemRewarded: false,
    busy: true,
    inventoryCount: 2,
    canDraw: true,
    canUse: true,
    mainItemName: "蘑菇",
    itemName: "金币",
    itemIcon: "",
  });
  assert.equal(
    sanitizeSnapshot({
      ...base,
      hand: { selectionId: "hand-9", groupId: 99, canDraw: true },
    }).hand.groupId,
    null,
  );
  assert.equal(
    sanitizeSnapshot({ ...base, hand: { groupId: 1, inventoryCount: 99 } }).hand
      .inventoryCount,
    3,
  );
});
test("the picker is hidden from the taskbar, the launcher menu and hand view are native actions", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync("desktop/windows.cjs", "utf8");
  assert.match(source, /skipTaskbar: true/);
  assert.match(source, /setAlwaysOnTop\(true, "screen-saver", 1\)/);
  assert.match(source, /action === "launcher"/);
  assert.match(source, /setSkipTaskbar\(true\)/);
  assert.match(source, /ensurePickerLevel/);
  assert.match(fs.readFileSync("renderer/picker.html", "utf8"), /id="launchHand"/);
  assert.match(
    fs.readFileSync("renderer/picker.js", "utf8"),
    /handJudge|handDraw/,
  );
});
test("the dock picker button opens the in-page picker while explicit external calls remain supported", () => {
  const path = require("node:path");
  const source = require("node:fs").readFileSync(
    path.join(process.env.GODPOWER_HTML_REPO || path.join(__dirname, "../../godpower-html"), "src/runtime/picker/selection-engine.js"),
    "utf8",
  );
  assert.doesNotMatch(source,/godpowerDesktop\.openPicker\(/);
  assert.match(source,/const external = internal && window\.godpowerDesktop\?\.role === "main"/);
  assert.match(source,/data-external-picker/);
});
test("the launcher menu stays inside the monitor work area", () => {
  const { visibleBounds, menuBounds } = require("../desktop/window-state.cjs");
  const displays = [
    { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
  ];
  const right = menuBounds({ x: 1848, y: 960 }, displays);
  assert.ok(right.x >= 0 && right.x + right.width <= 1920);
  assert.ok(right.y >= 0 && right.y + right.height <= 1040);
  assert.ok(
    right.height < 520,
    "the launcher menu is smaller than the reading panel",
  );
  const left = menuBounds({ x: 0, y: 0 }, displays);
  assert.ok(left.x >= 0);
  assert.ok(left.y >= 0);
  assert.equal(left.width, 360);
  assert.equal(left.height, 200);
  // The expanded panel keeps its own larger minimum.
  const panel = visibleBounds({ width: 480, height: 760 }, displays, null);
  assert.deepEqual([panel.width, panel.height], [480, 760]);
});
test("item cinematics accept only bounded local data and drop injected fields", () => {
  const png = "data:image/png;base64," + Buffer.alloc(64, 1).toString("base64");
  const base = {
    key: "green",
    caster: "第一组",
    itemName: "绿龟壳",
    icon: png,
    targets: [
      { name: "第二组", delta: -3, blocked: false, status: "中毒", evil: 1 },
      { name: "第三组", delta: 0, blocked: true },
    ],
    extra: "dropped",
  };
  const clean = sanitizeItemFx(base);
  assert.equal(clean.key, "green");
  assert.equal(clean.extra, undefined, "unknown top-level fields are dropped");
  assert.deepEqual(clean.targets, [
    { name: "第二组", delta: -3, blocked: false, effectChanged: false, status: "中毒", avatarDataUrl: "" },
    { name: "第三组", delta: 0, blocked: true, effectChanged: false, status: "", avatarDataUrl: "" },
  ]);
  for (const icon of [
    "https://example.com/a.png",
    "javascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "data:image/png;base64," + "A".repeat(400_001),
  ])
    assert.equal(sanitizeItemFx({ ...base, icon }).icon, "");
  assert.equal(sanitizeItemFx(null), null);
  assert.equal(sanitizeItemFx([]), null);
  assert.equal(sanitizeItemFx({ ...base, targets: [] }), null);
  assert.equal(
    sanitizeItemFx({ ...base, targets: Array(40).fill({ name: "g" }) }).targets
      .length,
    16,
    "targets stay bounded",
  );
  assert.equal(
    sanitizeItemFx({ ...base, targets: [{ name: "x", delta: 1.5 }] }).targets[0]
      .delta,
    0,
    "non-integer deltas fall back to zero",
  );
});
test("the item cinematic reuses the full-screen reveal window", () => {
  const fs = require("node:fs");
  const windows = fs.readFileSync("desktop/windows.cjs", "utf8");
  assert.match(windows, /ipcMain\.on\("gp:item-effect"/);
  assert.match(windows, /presentItemFx\(safe, effects\)/);
  assert.match(windows, /kind: "item"/);
  assert.match(
    windows,
    /presentItemFx\(payload, effects\)[\s\S]*?setAlwaysOnTop\(true, "screen-saver"\)/,
    "the cinematic inherits the topmost level",
  );
  assert.match(fs.readFileSync("preload/desktop.cjs", "utf8"), /showItemFx/);
  assert.match(fs.readFileSync("renderer/effect.js", "utf8"), /presentItem/);
  assert.match(
    fs.readFileSync("renderer/effect.html", "utf8"),
    /id="itemTargets"/,
  );
});
test("loadSaveSchema reuses preverified BUILD_INFO without re-hashing HTML while enforcing save-schema SHA-256", () => {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path"),
    crypto = require("node:crypto");
  const { verifyHtml } = require("../desktop/protocol.cjs");
  const { loadSaveSchema } = require("../desktop/save-vault-bridge.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-schema-preverify-"));
  fs.mkdirSync(path.join(dir, "resources"));
  const schemaSrc = "globalThis.SaveSchema = { validateV2: (d) => d };";
  const html = "<html>offline</html>";
  const info = {
    sourceCommit: "b".repeat(40),
    htmlSha256: crypto.createHash("sha256").update(html).digest("hex"),
    htmlBytes: Buffer.byteLength(html),
    sharedAssets: {
      "save-schema.js": crypto.createHash("sha256").update(schemaSrc).digest("hex"),
    },
  };
  try {
    fs.writeFileSync(path.join(dir, "resources/index.html"), html);
    fs.writeFileSync(path.join(dir, "resources/save-schema.js"), schemaSrc);
    fs.writeFileSync(path.join(dir, "resources/BUILD_INFO.json"), JSON.stringify(info));
    const verifiedBuild = verifyHtml(dir);
    assert.equal(typeof loadSaveSchema(dir, { verifiedBuild }).validateV2, "function");
    fs.appendFileSync(path.join(dir, "resources/save-schema.js"), "\n// tamper");
    assert.throws(() => loadSaveSchema(dir, { verifiedBuild }), /integrity/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("Windows caches display enumeration and invalidates on display-metrics-changed", () => {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path"),
    vm = require("node:vm");
  const { createRequire } = require("node:module");
  const winFile = path.resolve("desktop/windows.cjs");
  const localRequire = createRequire(winFile);
  let displayCalls = 0;
  const listeners = new Map();
  let currentDisplays = [{ id: 1, label: "Main", bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }];
  const mockElectron = {
    app: { getPath: () => os.tmpdir(), on() {} },
    BrowserWindow: class {},
    ipcMain: { handle() {}, on() {} },
    globalShortcut: { register: () => true, unregister() {} },
    screen: {
      on(ev, fn) { listeners.set(ev, fn); },
      getAllDisplays() { displayCalls++; return currentDisplays; },
      getPrimaryDisplay() { return currentDisplays[0]; },
    },
  };
  const out = { exports: {} };
  vm.runInNewContext(fs.readFileSync(winFile, "utf8"), {
    require: (n) => (n === "electron" ? mockElectron : localRequire(n)),
    module: out,
    exports: out.exports,
    __dirname: path.dirname(winFile),
    console,
    process,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  const w = new out.exports.Windows(os.tmpdir());
  assert.equal(w.state().shell.displays.length, 1);
  assert.equal(w.targetDisplay().id, 1);
  assert.equal(displayCalls, 1);
  currentDisplays = [
    ...currentDisplays,
    { id: 2, label: "Ext", bounds: { x: 1920, y: 0, width: 1280, height: 720 }, workArea: { x: 1920, y: 0, width: 1280, height: 720 }, scaleFactor: 1 },
  ];
  listeners.get("display-metrics-changed")();
  assert.equal(w.state().shell.displays.length, 2);
  assert.equal(displayCalls, 2);
});
test("pickerDraw and pickerUse commands and broker replies stay strictly bounded", async () => {
  assert.deepEqual(validateCommand("pickerDraw", { resultId: "pick-1" }), {
    resultId: "pick-1",
  });
  assert.deepEqual(validateCommand("pickerUse", { resultId: "pick-1" }), {
    resultId: "pick-1",
  });
  assert.throws(() => validateCommand("pickerDraw", {}));
  assert.throws(() =>
    validateCommand("pickerUse", { resultId: "pick-1", extra: true }),
  );
  assert.throws(() =>
    validateCommand("pickerDraw", { resultId: "x".repeat(121) }),
  );
  const sent = [];
  const b = new Broker((m) => sent.push(m));
  b.ready = true;
  const p = command(b, 1, "pickerDraw", { resultId: "pick-1" });
  b.reply({
    id: sent[0].id,
    result: {
      ok: true,
      persisted: true,
      itemKey: "mushroom",
      itemName: "超级蘑菇",
      secret: "dropped",
    },
  });
  assert.deepEqual(await p, {
    ok: true,
    persisted: true,
    itemKey: "mushroom",
    itemName: "超级蘑菇",
  });
  b.reset();
});
test("snapshot sanitizer preserves picker item metadata and enforces itemsEnabled gate", () => {
  const base = {
    protocolVersion: 1,
    phase: "revealed",
    mode: "group",
    itemsEnabled: true,
    groups: [{ id: 1, name: "一组", color: "#123456", members: 2, score: 5 }],
    result: {
      id: "pick-2",
      mode: "group",
      groupId: 1,
      groupName: "一组",
      groupNo: 1,
      color: "#123456",
      score: 5,
      name: "一组",
      number: null,
      inventoryCount: 2,
      canDraw: true,
      drawReason: "",
      canUse: true,
      useLabel: "使用主要道具",
      mainItemKey: "coin",
      mainItemName: "金币",
      mainItemCharges: 3,
    },
    slots: [1, 2, 5, -1, -2, -5],
    history: [],
  };
  const enabled = sanitizeSnapshot(base);
  assert.equal(enabled.itemsEnabled, true);
  assert.equal(enabled.result.inventoryCount, 2);
  assert.equal(enabled.result.canDraw, true);
  assert.equal(enabled.result.canUse, true);
  assert.equal(enabled.result.mainItemKey, "coin");
  assert.equal(enabled.result.mainItemName, "金币");
  assert.equal(enabled.result.mainItemCharges, 3);
  const disabled = sanitizeSnapshot({ ...base, itemsEnabled: false });
  assert.equal(disabled.itemsEnabled, false);
  assert.equal(disabled.result.canDraw, false);
  assert.equal(disabled.result.canUse, false);
  const clamped = sanitizeSnapshot({
    ...base,
    result: { ...base.result, inventoryCount: 9, mainItemCharges: -4 },
  });
  assert.equal(clamped.result.inventoryCount, 3);
  assert.equal(clamped.result.mainItemCharges, 0);
});
test("item draw cinematics sanitize local icons/reelIcons and reuse the fullscreen effect surface", () => {
  const fs = require("node:fs");
  const { sanitizeItemDrawFx } = require("../desktop/contracts.cjs");
  const png = "data:image/png;base64," + Buffer.alloc(48, 2).toString("base64");
  const webp = "data:image/webp;base64,UklGRg==";
  const clean = sanitizeItemDrawFx({
    groupName: "第一组",
    groupAvatarDataUrl: webp,
    key: "mushroom",
    itemName: "蘑菇",
    icon: png,
    reelIcons: [
      ...Array(15).fill(png),
      "https://evil.example/x.png",
    ],
    extra: "drop-me",
  });
  assert.equal(clean.groupName, "第一组");
  assert.equal(clean.groupAvatarDataUrl, webp);
  assert.equal(clean.key, "mushroom");
  assert.equal(clean.itemName, "蘑菇");
  assert.equal(clean.icon, png);
  assert.equal(clean.reelIcons.length, 12);
  assert.equal(clean.extra, undefined);
  assert.equal(sanitizeItemDrawFx(null), null);
  assert.equal(sanitizeItemDrawFx({ groupName: "一组" }), null);
  const windows = fs.readFileSync("desktop/windows.cjs", "utf8");
  assert.match(windows, /ipcMain\.on\("gp:item-draw-effect"/);
  assert.match(windows, /presentItemDrawFx\(safe, effects\)/);
  assert.match(windows, /kind: "itemDraw"/);
  assert.match(
    windows,
    /presentItemDrawFx\(payload, effects\)[\s\S]*?setAlwaysOnTop\(true, "screen-saver"\)/,
  );
  assert.match(fs.readFileSync("preload/desktop.cjs", "utf8"), /showItemDrawFx/);
  assert.match(fs.readFileSync("renderer/picker.html", "utf8"), /id="pickerDraw"/);
  assert.match(fs.readFileSync("renderer/picker.html", "utf8"), /id="pickerUse"/);
  assert.match(fs.readFileSync("renderer/effect.js", "utf8"), /presentItemDraw/);
  assert.match(fs.readFileSync("renderer/effect.html", "utf8"), /id="itemDrawReel"/);
});
test("showLauncher preserves saved iconPosition and savePicker ignores launcher bounds", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const vm = require("node:vm");
  const { createRequire } = require("node:module");
  const winFile = path.resolve("desktop/windows.cjs");
  const localRequire = createRequire(winFile);
  const display = {
    id: 1,
    label: "Main",
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1,
  };
  const mockElectron = {
    app: { on() {}, getPath: () => os.tmpdir(), setAppUserModelId() {} },
    BrowserWindow: class {},
    dialog: {},
    ipcMain: { on() {}, handle() {} },
    Menu: { buildFromTemplate: () => ({}) },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createEmpty: () => ({}) },
    Tray: class {},
    globalShortcut: { register: () => true, unregister() {} },
    screen: {
      on() {},
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
    },
  };
  const out = { exports: {} };
  vm.runInNewContext(fs.readFileSync(winFile, "utf8"), {
    require: (n) => (n === "electron" ? mockElectron : localRequire(n)),
    module: out,
    exports: out.exports,
    __dirname: path.dirname(winFile),
    console,
    process,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-launcher-"));
  const w = new out.exports.Windows(dir);
  let bounds = { x: 1820, y: 920, width: 72, height: 72 };
  w.picker = {
    isDestroyed: () => false,
    getBounds: () => ({ ...bounds }),
    setMinimumSize() {},
    setResizable() {},
    setBounds(next) { bounds = { ...next }; },
    setAlwaysOnTop() {},
    setVisibleOnAllWorkspaces() {},
    setSkipTaskbar() {},
    setTitle() {},
    setIcon() {},
    moveTop() {},
    webContents: { isDestroyed: () => true, send() {} },
  };
  w.pickerCollapsed = true;
  w.pickerView = "icon";
  w.showLauncher();
  assert.deepEqual(w.preferences.value.iconPosition, { x: 1820, y: 920, width: 72, height: 72 });
  assert.notEqual(bounds.x, 1820);
  // Subsequent bounds-change save while launcher is open must NOT overwrite iconPosition.
  w.savePicker();
  assert.deepEqual(w.preferences.value.iconPosition, { x: 1820, y: 920, width: 72, height: 72 });
  w.hideLauncher();
  assert.equal(bounds.x, 1820);
  assert.equal(bounds.y, 920);
  w.clearLevelTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("desktop, preload, and renderer sources contain zero patch-version markers", () => {
  const path = require("node:path");
  const fs = require("node:fs");
  const allowed = new Set([
    "validateV2",
    "assertV2",
    "desktop-windows-v1.json",
    "save-library-v2",
    "godpower_state_v1",
    "godpower_state_v2",
    "godpower_classroom_roster_v1",
    "deepseek-v4.1-flash",
    "V16",
    "V27",
  ]);
  const repoRoot = path.resolve(__dirname, "..");
  const violations = [];
  for (const dirName of ["desktop", "preload", "renderer"]) {
    const dirPath = path.join(repoRoot, dirName);
    for (const name of fs.readdirSync(dirPath)) {
      if (name === "animal-fonts.css" || !/\.(?:cjs|js|html|css)$/.test(name)) continue;
      const abs = path.join(dirPath, name);
      const lines = fs.readFileSync(abs, "utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const matches = line.match(/[A-Za-z0-9_$-]*[Vv][0-9][A-Za-z0-9_.-]*/g);
        if (!matches) continue;
        for (const tok of matches) {
          if (allowed.has(tok)) continue;
          if (tok === "v1" && /\/v1\b/.test(line)) continue;
          if (/\bd="/.test(line) && /^\d*V\d+/.test(tok)) continue;
          violations.push(`${dirName}/${name}:${i + 1}: forbidden version marker "${tok}"`);
        }
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("sanitizeSnapshot preserves lessonActive and tooltipsEnabled with safe defaults", () => {
  const base = {
    protocolVersion: 1,
    phase: "idle",
    mode: "individual",
    groups: [{ id: 1, name: "一组", color: "#123456", members: 2, score: 0 }],
    slots: [1, 2, 5, -1, -2, -5],
    history: [],
  };
  const defaults = sanitizeSnapshot(base);
  assert.equal(defaults.lessonActive, false);
  assert.equal(defaults.tooltipsEnabled, true);
  const active = sanitizeSnapshot({
    ...base,
    lessonActive: true,
    tooltipsEnabled: false,
  });
  assert.equal(active.lessonActive, true);
  assert.equal(active.tooltipsEnabled, false);
});

test("evaluateLessonQuitGuard blocks unfinished class close until force-close is confirmed", () => {
  const { evaluateLessonQuitGuard } = require("../desktop/lesson-quit-guard.cjs");
  let prompts = 0;
  assert.deepEqual(
    evaluateLessonQuitGuard({
      lessonActive: true,
      forceQuitApproved: false,
      rendererQuitFlushed: false,
      testMode: false,
      promptForceQuit: () => {
        prompts++;
        return false;
      },
    }),
    { allowQuit: false, approveForceQuit: false },
  );
  assert.equal(prompts, 1);

  assert.deepEqual(
    evaluateLessonQuitGuard({
      lessonActive: true,
      forceQuitApproved: false,
      rendererQuitFlushed: false,
      testMode: false,
      promptForceQuit: () => {
        prompts++;
        return true;
      },
    }),
    { allowQuit: true, approveForceQuit: true },
  );
  assert.equal(prompts, 2);

  for (const bypass of [
    { lessonActive: false },
    { lessonActive: true, testMode: true },
    { lessonActive: true, forceQuitApproved: true },
    { lessonActive: true, rendererQuitFlushed: true },
  ]) {
    assert.deepEqual(
      evaluateLessonQuitGuard({
        forceQuitApproved: false,
        rendererQuitFlushed: false,
        testMode: false,
        ...bypass,
        promptForceQuit: () => {
          prompts++;
          return false;
        },
      }),
      { allowQuit: true, approveForceQuit: false },
    );
  }
  assert.equal(prompts, 2, "bypass states must not prompt the user");
});

test("Windows before-quit blocks unfinished lesson on cancel and flushes save once on force-close", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const vm = require("node:vm");
  const { createRequire } = require("node:module");
  const winFile = path.resolve("desktop/windows.cjs");
  const localRequire = createRequire(winFile);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-lesson-quit-"));
  const handlers = {};
  const sent = [];
  let quits = 0;
  let prevented = 0;
  let showedMain = 0;
  let promptCalls = 0;
  let promptResult = false;
  const app = {
    getPath: () => dir,
    on: (name, fn) => {
      handlers[name] = fn;
    },
    quit: () => {
      quits++;
      handlers["before-quit"]({ preventDefault: () => prevented++ });
    },
  };
  const mockElectron = {
    app,
    BrowserWindow: class {},
    dialog: { showMessageBoxSync: () => 0 },
    ipcMain: { on() {}, handle() {} },
    globalShortcut: { register: () => true, unregister() {} },
    screen: { on() {}, getAllDisplays: () => [], getPrimaryDisplay: () => ({ id: 1 }) },
  };
  const out = { exports: {} };
  vm.runInNewContext(fs.readFileSync(winFile, "utf8"), {
    require: (n) => (n === "electron" ? mockElectron : localRequire(n)),
    module: out,
    exports: out.exports,
    __dirname: path.dirname(winFile),
    console,
    process: { ...process, env: { ...process.env, GODPOWER_TEST_MODE: "" } },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  const { Windows } = out.exports;
  Windows.prototype.installIPC = () => {};
  Windows.prototype.savePicker = () => {};
  Windows.prototype.closeEffect = () => {};
  const w = new Windows(dir, {
    promptLessonQuit: () => {
      promptCalls++;
      return promptResult;
    },
  });
  w.showMain = () => {
    showedMain++;
  };
  w.main = {
    isDestroyed: () => false,
    webContents: { send: (channel, value) => sent.push({ channel, value }) },
  };
  w.broker.ready = true;
  w.broker.snapshot = { lessonActive: true };
  try {
    // Cancel: blocks quit, returns to main, does not flush.
    handlers["before-quit"]({ preventDefault: () => prevented++ });
    assert.equal(promptCalls, 1);
    assert.equal(prevented, 1);
    assert.equal(showedMain, 1);
    assert.equal(w.quitting, false);
    assert.equal(w.forceQuitApproved, false);
    assert.equal(sent.length, 0);

    // Force-close: approves once, triggers gp:save-flush, and finishes quit without re-prompting.
    promptResult = true;
    handlers["before-quit"]({ preventDefault: () => prevented++ });
    assert.equal(promptCalls, 2);
    assert.equal(w.forceQuitApproved, true);
    assert.equal(w.quitting, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].channel, "gp:save-flush");
    w.saveFlush.reply({ id: sent[0].value.id, ok: true });
    await new Promise(setImmediate);
    assert.equal(quits, 1);
    assert.equal(promptCalls, 2, "force-close confirmation must not re-prompt after flush");
  } finally {
    await w.saveFile.whenIdle();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

