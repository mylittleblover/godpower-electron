"use strict";
const api = window.godpowerDesktop,
  $ = (id) => document.getElementById(id),
  modeButtons = [...document.querySelectorAll("[data-mode]")];
let current = null,
  revision = -1,
  pending = false,
  lastSignature = "",
  lastGroups = "",
  lastHandGroups = "",
  view = "icon",
  pane = "picker",
  handGroupId = null;
const errors = {
  BUSY: "抽选尚未完成，请稍候。",
  LOCKED: "课堂已锁定，请在主窗口解锁后操作。",
  STALE_RESULT: "结果已变化，请重新确认目标。",
  STALE_HAND_SESSION: "举手小组已变化，请重新选择。",
  ALREADY_JUDGED: "本次举手已经判定，请重新选择小组。",
  ANSWER_NOT_CORRECT: "回答正确后才能加分或抽道具。",
  REWARD_ALREADY_GIVEN: "本次举手已经发放过道具。",
  NO_DRAW: "该组当前不能抽取道具（负分或三个道具槽已满）。",
  NO_ITEM: "该组当前没有可使用的主要道具。",
  ITEM_NOT_USED: "道具未能发动，请检查当前条件。",
  ITEMS_DISABLED: "当前已关闭道具系统。",
  INVALID_SCORE: "请输入非零安全整数。",
  COMMAND_REJECTED: "课堂拒绝了本次操作，请检查主窗口状态。",
  MAIN_UNAVAILABLE: "主窗口未就绪，请打开或恢复主窗口。",
  COMMAND_TIMEOUT:
    "操作确认超时，请先检查主窗口。为避免重复赋分，不会自动重试。",
  STALE_EPOCH: "主窗口已刷新，请等待重新同步。",
  NOT_STARTED: "没有可抽选的候选人，请在主课堂检查名单。",
};
function message(text) {
  $("message").textContent = text || "";
}
async function run(action, payload = {}) {
  if (pending) return;
  pending = true;
  render(current);
  try {
    const r = await api.command(action, payload);
    if (r.ok && action === "handSelect" && r.session?.selectionId)
      handGroupId = r.session.groupId;
    if (r.ok) {
      if (action === "handJudge") message(payload.correct ? "已记正确。" : "已记错误。");
      else if (action === "handDraw" || action === "pickerDraw")
        message(r.itemName ? `抽到「${r.itemName}」。` : "道具已发放。");
      else if (action === "pickerUse" || action === "handUse")
        message(r.itemName ? `已发动「${r.itemName}」。` : "道具已发动。");
      else if (action === "handScore") message("积分已更新。");
      else message(r.persisted === false ? "更改尚未保存，请在主窗口导出备份。" : "");
    } else message(errors[r.error] || r.error);
    return r;
  } catch (e) {
    message(e.message);
  } finally {
    pending = false;
    render(current);
  }
}
function setView(next) {
  view = next;
  document.body.dataset.view = next;
  $("launcher").hidden = next !== "launcher";
}
function selectPane(next) {
  pane = next === "hand" ? "hand" : "picker";
  render(current);
}function syncScoreSlots(id, slots, onPick, disabled) {
  const el = $(id);
  const key = Array.isArray(slots) ? slots.join(",") : "";
  if (el.dataset.values !== key) {
    el.replaceChildren(
      ...(slots || []).map((delta) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = (delta > 0 ? "+" : "−") + Math.abs(delta);
        b.className = delta > 0 ? "positive" : "negative";
        b.addEventListener("click", () => onPick(delta));
        return b;
      }),
    );
    el.dataset.values = key;
  }
  el.querySelectorAll("button").forEach((b) => (b.disabled = disabled));
}
function syncButtonGroup(container, isPressed, disabled) {
  for (const b of container.children) {
    const pressed = String(isPressed(Number(b.dataset.groupId)));
    if (b.getAttribute("aria-pressed") !== pressed)
      b.setAttribute("aria-pressed", pressed);
    if (b.disabled !== disabled) b.disabled = disabled;
  }
}
function render(state) {
  if (!state || state.revision < revision) return;
  current = state;
  revision = state.revision;
  const s = state.snapshot;
  window.GodpowerTooltips?.setEnabled?.(s?.tooltipsEnabled !== false);
  const marx = s?.theme === "marx";
  const theme = marx ? "marx" : "classic";
  if (document.body.dataset.theme !== theme) document.body.dataset.theme = theme;
  if (
    document.documentElement?.dataset &&
    document.documentElement.dataset.theme !== theme
  )
    document.documentElement.dataset.theme = theme;
  document.body.classList.toggle("theme-marx", marx);
  const glyph = marx ? "★" : "✦";
  const pickerGlyph = $("pickerGlyph");
  if (pickerGlyph.textContent !== glyph) pickerGlyph.textContent = glyph;
  const collapsed = String(state.shell.collapsed);
  if (document.body.dataset.collapsed !== collapsed)
    document.body.dataset.collapsed = collapsed;
  // The native window owns the current view; the renderer mirrors it so a
  // collapsed icon, the launcher menu and the panel never disagree.
  const shellView = state.shell.view || "icon";
  view = shellView;
  if (document.body.dataset.view !== view) document.body.dataset.view = view;
  const launcher = $("launcher");
  const hideLauncher = view !== "launcher";
  if (launcher.hidden !== hideLauncher) launcher.hidden = hideLauncher;
  const title = `课堂点名 · ${marx ? "马克思的力量" : "上帝的力量"}`;
  if (document.title !== title) document.title = title;
  // When collapsed to the floating icon, defer hidden panel DOM reconciliation
  // until the launcher opens or the panel expands (Windows broadcasts fresh state).
  if (state.shell.collapsed && shellView === "icon") return;
  const ready = state.ready && !!s,
    busy = !ready || pending;
  const brandGlyph = $("brandGlyph");
  if (brandGlyph.textContent !== glyph) brandGlyph.textContent = glyph;
  document.body.dataset.ready = ready;
  $("connection").textContent = ready
    ? "主课堂已连接 · 实时同步"
    : "主窗口未就绪 · 可点击恢复";
  $("pin").checked = state.shell.alwaysOnTop;
  $("effects").checked = state.shell.effectsEnabled;
  $("skip").disabled = !state.shell.effectActive;
  const displays = Array.isArray(state.shell.displays) ? state.shell.displays : [];
  const displaySignature = displays
    .map((d) => `${d.id}:${d.label}:${d.bounds?.width}x${d.bounds?.height}`)
    .join("|");
  if ($("display").dataset.signature !== displaySignature) {
    $("display").replaceChildren(
      ...displays.map((d, i) => {
        const o = document.createElement("option");
        o.value = d.id;
        o.textContent = `${d.label || "显示器 " + (i + 1)} · ${d.bounds.width}×${d.bounds.height}`;
        return o;
      }),
    );
    $("display").dataset.signature = displaySignature;
  }
  $("display").value = state.shell.displayId;
  if (shellView === "hand") pane = "hand";
  else if (shellView === "picker") pane = "picker";
  const handView = pane === "hand";
  $("panelTitle").textContent = handView ? "课堂举手" : "课堂点名";
  $("modes").hidden = handView;
  $("pickerPane").hidden = handView;
  $("handPane").hidden = !handView;
  if (handView) {
    renderHand(s, busy, state);
    return;
  }
  const modeDisabled =
    busy || ["rolling", "settling", "preparing"].includes(s?.phase);
  for (const b of modeButtons) {
    b.disabled = modeDisabled;
    b.setAttribute("aria-pressed", String(b.dataset.mode === s?.mode));
  }
  if (!s) {
    $("lever").disabled = true;
    $("spinAction").disabled = true;
    $("pickerDraw").disabled = true;
    $("pickerUse").disabled = true;
    return;
  }
  const spinning = ["rolling", "preparing", "settling"].includes(s.phase);
  $("antiRepeat").checked = s.antiRepeat;
  $("antiRepeat").disabled = busy || spinning;
  $("resetPool").disabled = busy || spinning;
  $("remaining").textContent = s.remaining;
  $("cancel").disabled = busy || !spinning;
  const leverDisabled = busy || ["preparing", "settling"].includes(s.phase);
  $("lever").disabled = leverDisabled;
  $("lever").setAttribute(
    "aria-label",
    s.phase === "rolling" ? "停止抽选" : "开始抽选",
  );
  const spinAction = $("spinAction");
  spinAction.disabled = leverDisabled;
  spinAction.dataset.action = s.phase === "rolling" ? "stop" : "start";
  spinAction.textContent = s.phase === "rolling" ? "停止抽选" : "开始抽选";
  $("phase").textContent = {
    idle: "准备就绪",
    preparing: "正在准备…",
    rolling: "抽选中 · 拉动拉杆停止",
    settling: "正在减速…",
    revealed: "抽取完成",
  }[s.phase];
  const machine = $("machine"),
    reel = $("reel"),
    changed = machine.dataset.phase !== s.phase;
  const reelName = (index) =>
    s.mode === "individual"
      ? s.preview.student || "课堂之星"
      : s.mode === "group"
        ? s.preview.group || "幸运小组"
        : (index % 2 ? s.preview.student : s.preview.group) || "课堂之星";
  if (changed && s.phase === "settling") {
    const result = s.result?.name || "揭晓中";
    [...reel.children].forEach((e, i) => {
      e.textContent = i === 4 ? result : reelName(i);
    });
  } else if (s.phase === "rolling") {
    [...reel.children].forEach((e, i) => (e.textContent = reelName(i)));
  } else if (s.phase === "idle")
    [...reel.children].forEach((e) => (e.textContent = "准备好了吗"));
  if (s.phase === "revealed")
    $("finalName").textContent = s.result?.name || "结果已失效";
  machine.dataset.phase = s.phase;
  $("resultGroup").textContent = s.result
    ? `${s.result.groupName}${s.result.number !== null ? " · 学号 " + s.result.number : ""}`
    : "让每一次回答都有闪光时刻";
  $("target").textContent = s.result
    ? s.locked
      ? `${s.result.groupName} · 课堂已锁定`
      : `${s.result.groupName} · 当前 ${s.result.score} 分`
    : "抽中后可用";
  $("unlockClassroom").hidden =
    !(s.locked && s.phase === "revealed" && !!s.result);
  const scoreDisabled = busy || s.phase !== "revealed" || !s.result || s.locked;
  syncScoreSlots(
    "slots",
    s.slots,
    (delta) => run("score", { delta, resultId: current.snapshot.result.id }),
    scoreDisabled,
  );
  $("customScore").querySelector("button").disabled = scoreDisabled;
  $("delta").disabled = scoreDisabled;
  const itemsEnabled = s.itemsEnabled !== false;
  $("pickerItemActions").hidden = !itemsEnabled;
  const hasResult = ready && s.phase === "revealed" && !!s.result;
  $("pickerDraw").disabled =
    !itemsEnabled || scoreDisabled || s.result?.canDraw !== true;
  $("pickerUse").disabled =
    !itemsEnabled || scoreDisabled || s.result?.canUse !== true;
  $("pickerDrawLabel").textContent = "抽取道具";
  $("pickerDraw").title = hasResult
    ? s.result.canDraw
      ? "为当前小组抽取道具"
      : s.result.drawReason || "当前不可抽取道具"
    : "抽中后可用";
  $("pickerUseLabel").textContent =
    hasResult && s.result.mainItemName
      ? `使用：${s.result.mainItemName}`
      : "使用道具";
  $("pickerUse").title = hasResult
    ? s.result.useLabel || "使用主要道具"
    : "抽中后可用";
  $("pickerInventory").textContent = hasResult
    ? `道具栏 ${s.result.inventoryCount || 0}/3${
        s.result.mainItemName
          ? ` · 主道具：${s.result.mainItemName}${s.result.mainItemCharges > 1 ? ` ×${s.result.mainItemCharges}` : ""}`
          : ""
      }${!s.result.canDraw && s.result.drawReason ? ` · ${s.result.drawReason}` : ""}`
    : "道具栏 0/3";
  $("preselection").hidden = s.mode !== "two_tier";
  const activeGroups = s.groups.filter((g) => g.members > 0);
  const groupStructure = activeGroups.map((g) => `${g.id}:${g.name}`).join("\n");
  if (groupStructure !== lastGroups) {
    lastGroups = groupStructure;
    $("groupChips").replaceChildren(
      ...activeGroups.map((g) => {
        const b = document.createElement("button");
        b.dataset.groupId = String(g.id);
        b.textContent = g.name;
        b.addEventListener("click", () => run("preselect", { groupId: g.id }));
        return b;
      }),
    );
  }
  const preselectedSet = new Set(s.preselectedGroupIds || []);
  syncButtonGroup(
    $("groupChips"),
    (groupId) => preselectedSet.has(groupId),
    busy || spinning,
  );
  const signature = s.history.map((h) => `${h.time}|${h.text}`).join("\n");
  if (signature !== lastSignature) {
    lastSignature = signature;
    $("historyCount").textContent = `· ${s.history.length} 条`;
    $("history").replaceChildren(
      ...s.history
        .slice()
        .reverse()
        .map((h) => {
          const li = document.createElement("li"),
            time = document.createElement("small");
          time.textContent = new Date(h.time).toLocaleTimeString();
          li.append(time, document.createTextNode(h.text));
          return li;
        }),
    );
  }
  if (s.unsaved) message("课堂有尚未保存的更改，请在主窗口导出备份。");
}
/* Hand controls reuse the main classroom rules; this window never owns scores. */
function renderHand(s, busy, state) {
  const hand = s?.hand || {},
    locked = !!s?.locked;
  const active = hand.groupId != null ? hand.groupId : handGroupId;
  if (hand.groupId != null) handGroupId = hand.groupId;
  $("handStatus").textContent = !s
    ? "主课堂未就绪"
    : locked
      ? "课堂已锁定"
      : hand.rewardComplete
        ? "本次奖励已完成 · 请选择下一组"
      : active == null
        ? "选择举手小组"
        : hand.correct === true
          ? hand.itemRewarded
            ? "已发放道具"
            : "回答正确 · 可选择奖励"
          : hand.correct === false
            ? "回答错误 · 本次不发放奖励"
            : "请判定回答";
  $("unlockHand").hidden = !(locked && s);
  const groupStructure = (s?.groups || [])
    .map((g) => `${g.id}:${g.groupNo}:${g.name}`)
    .join("\n");
  if (groupStructure !== lastHandGroups) {
    lastHandGroups = groupStructure;
    $("handGroups").replaceChildren(
      ...(s?.groups || []).map((g) => {
        const b = document.createElement("button");
        b.dataset.groupId = String(g.id);
        b.textContent = `${String(g.groupNo).padStart(2, "0")} · ${g.name}`;
        b.className = "hand-group";
        b.addEventListener("click", async () => {
          handGroupId = g.id;
          await run("handSelect", { groupId: g.id });
        });
        return b;
      }),
    );
  }
  syncButtonGroup(
    $("handGroups"),
    (groupId) => groupId === active,
    busy || locked,
  );
  const canReward = !!s && hand.correct === true && !hand.rewardComplete && !locked;
  $("handRewards").hidden = !canReward;
  if (!canReward) return;
  const group = s.groups.find((g) => g.id === active);
  $("handRewardTarget").textContent = group
    ? `${group.name}${hand.itemName ? " · 已获得 " + hand.itemName : ""}`
    : "";
  syncScoreSlots(
    "handSlots",
    s.slots,
    (delta) =>
      run("handScore", {
        groupId: current?.snapshot?.hand?.groupId,
        selectionId: current?.snapshot?.hand?.selectionId,
        delta,
      }),
    busy || locked || !hand.canScore,
  );
  $("handCustomScore").querySelector("button").disabled = busy || locked || !hand.canScore;
  $("handDelta").disabled = busy || locked || !hand.canScore;
  $("handDraw").disabled = busy || locked || !hand.canDraw;
  $("handDrawLabel").textContent = hand.itemRewarded
    ? `已获得 ${hand.itemName || "道具"}`
    : hand.canDraw
      ? "抽取道具"
      : `抽取道具（${hand.inventoryCount || 0}/3）`;
  $("handUse").hidden = active == null;
  $("handUse").disabled = busy || locked || hand.canUse !== true;
  $("handUseLabel").textContent = hand.mainItemName
    ? `使用：${hand.mainItemName}`
    : "没有主要道具";
  $("handInventory").textContent = `道具栏 ${hand.inventoryCount || 0}/3`;
  void state;
}
modeButtons.forEach((b) =>
  b.addEventListener("click", () => run("mode", { mode: b.dataset.mode })),
);
const triggerSpin = () =>
  run(current?.snapshot?.phase === "rolling" ? "stop" : "start");
$("lever").addEventListener("click", triggerSpin);
$("spinAction").addEventListener("click", triggerSpin);
$("antiRepeat").addEventListener("change", (e) =>
  run("antiRepeat", { enabled: e.target.checked }),
);
let resetPoolConfirmTimer = null;
const resetPoolBtn = $("resetPool");
const resetPoolDefaultLabel = resetPoolBtn.textContent || "重置奖池";
function disarmResetPool() {
  clearTimeout(resetPoolConfirmTimer);
  resetPoolConfirmTimer = null;
  delete resetPoolBtn.dataset.confirmArmed;
  resetPoolBtn.textContent = resetPoolDefaultLabel;
}
resetPoolBtn.addEventListener("click", () => {
  if (resetPoolBtn.dataset.confirmArmed === "true") {
    disarmResetPool();
    run("resetPool");
    return;
  }
  resetPoolBtn.dataset.confirmArmed = "true";
  resetPoolBtn.textContent = "再点确认重置";
  message("再次点击“重置奖池”即可清空防重复记录（已有点名历史会保留）。");
  clearTimeout(resetPoolConfirmTimer);
  resetPoolConfirmTimer = setTimeout(disarmResetPool, 3500);
});
$("cancel").addEventListener("click", () => run("cancel"));
$("customScore").addEventListener("submit", (e) => {
  e.preventDefault();
  const delta = Number($("delta").value);
  if (!Number.isSafeInteger(delta) || !delta) {
    message("请输入非零安全整数。");
    return;
  }
  const resultId = current?.snapshot?.result?.id;
  if (!resultId) {
    message("请先完成点名抽取。");
    return;
  }
  run("score", { delta, resultId });
});
$("pickerDraw").addEventListener("click", () => {
  const resultId = current?.snapshot?.result?.id;
  if (resultId) run("pickerDraw", { resultId });
});
$("pickerUse").addEventListener("click", () => {
  const resultId = current?.snapshot?.result?.id;
  if (resultId) run("pickerUse", { resultId });
});
$("handCustomScore").addEventListener("submit", (e) => {
  e.preventDefault();
  const delta = Number($("handDelta").value);
  if (!Number.isSafeInteger(delta) || !delta) {
    message("请输入非零安全整数。");
    return;
  }
  run("handScore", {
    groupId: current?.snapshot?.hand?.groupId,
    selectionId: current?.snapshot?.hand?.selectionId,
    delta,
  });
});
$("handDraw").addEventListener("click", () =>
  run("handDraw", {
    groupId: current?.snapshot?.hand?.groupId,
    selectionId: current?.snapshot?.hand?.selectionId,
  }),
);
$("handUse").addEventListener("click", () =>
  run("handUse", {
    groupId: current?.snapshot?.hand?.groupId,
    selectionId: current?.snapshot?.hand?.selectionId,
  }),
);
for (const [id, action] of [
  ["showMain", "showMain"],
  ["skip", "skip"],
])
  $(id).addEventListener("click", () =>
    api.windowAction(action).catch((e) => message(e.message)),
  );
for (const [id, action] of [
  ["pin", "pin"],
  ["effects", "effects"],
  ["display", "display"],
])
  $(id).addEventListener("change", async (e) => {
    const r = await api.windowAction(
      action,
      id === "display" ? Number(e.target.value) : e.target.checked,
    );
    if (!r.ok) message("窗口设置仅在本次运行中生效，写入失败。");
  });
api.onState(render);
api
  .getState()
  .then(render)
  .catch((e) => message(e.message));

$("launchPicker").addEventListener("click", async () => {
  selectPane("picker");
  await api.windowAction("expand", "picker");
});
$("launchHand").addEventListener("click", async () => {
  selectPane("hand");
  await api.windowAction("expand", "hand");
});
$("collapse").addEventListener("click", async () => {
  await api.windowAction("collapse");
});
const openUnlockWindow = async () => {
  const r = await api.windowAction("unlock");
  if (!r.ok) message("无法打开课堂解锁窗口，请检查主课堂状态。");
};
$("unlockClassroom").addEventListener("click", openUnlockWindow);
$("unlockHand").addEventListener("click", openUnlockWindow);
let iconPointer = null,
  iconMoveFrame = null,
  iconMovePoint = null;
const pointerPoint = (e) => ({ x: e.screenX, y: e.screenY });
$("pickerIcon").addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || e.isPrimary === false) return;
  e.preventDefault();
  iconPointer = e.pointerId;
  e.currentTarget.setPointerCapture(e.pointerId);
  void api.windowAction("dragStart", pointerPoint(e));
});
$("pickerIcon").addEventListener("pointermove", (e) => {
  if (e.pointerId !== iconPointer) return;
  e.preventDefault();
  iconMovePoint = pointerPoint(e);
  if (iconMoveFrame !== null) return;
  iconMoveFrame = requestAnimationFrame(() => {
    iconMoveFrame = null;
    void api.windowAction("dragMove", iconMovePoint);
  });
});
function endIconPointer(e, cancelled = false) {
  if (e.pointerId !== iconPointer) return;
  if (iconMoveFrame !== null) cancelAnimationFrame(iconMoveFrame);
  iconMoveFrame = null;
  iconPointer = null;
  void api.windowAction(cancelled ? "dragCancel" : "dragEnd", pointerPoint(e));
}
$("pickerIcon").addEventListener("pointerup", (e) => endIconPointer(e));
$("pickerIcon").addEventListener("pointercancel", (e) => endIconPointer(e, true));
$("pickerIcon").addEventListener("lostpointercapture", (e) =>
  endIconPointer(e, true),
);
$("pickerIcon").addEventListener("keydown", async (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    const r = await api.windowAction("launcher");
    if (r.ok) setView("launcher");
  }
});

/* Classroom companion countdown timer inside floating picker (syncs to collapsed ball). */
(() => {
  const clockEl = $("pickerTimerClock");
  const toggleBtn = $("pickerTimerToggle");
  const resetBtn = $("pickerTimerReset");
  const iconLabel =
    typeof document.querySelector === "function"
      ? document.querySelector("#pickerIcon span")
      : null;
  if (!clockEl || !toggleBtn || !resetBtn) return;

  let remainingSec = 0;
  let running = false;
  let timerId = null;

  function fmt(sec) {
    const s = Math.max(0, Math.round(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function chimeDone() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const now = ctx.currentTime + 0.01;
      [783.99, 1046.5, 1318.51].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
        gain.gain.linearRampToValueAtTime(0.14, now + idx * 0.14 + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + idx * 0.14 + 0.52);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.55);
      });
      setTimeout(() => ctx.close?.().catch(() => {}), 1100);
    } catch (_) {}
  }

  function paint() {
    clockEl.textContent = fmt(remainingSec);
    clockEl.dataset.urgent = String(running && remainingSec > 0 && remainingSec <= 10);
    toggleBtn.disabled = remainingSec <= 0;
    resetBtn.disabled = remainingSec <= 0 && !running;
    toggleBtn.textContent = running ? "暂停" : "继续";
    if (iconLabel) {
      iconLabel.textContent =
        running && remainingSec > 0 ? fmt(remainingSec) : "点名";
    }
  }

  function stopInterval() {
    if (timerId != null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function start(seconds) {
    stopInterval();
    remainingSec = Math.max(1, Math.round(seconds));
    running = true;
    paint();
    timerId = setInterval(() => {
      remainingSec = Math.max(0, remainingSec - 1);
      if (remainingSec <= 0) {
        running = false;
        stopInterval();
        paint();
        chimeDone();
        message("课堂倒计时结束！");
        return;
      }
      paint();
    }, 1000);
  }

  document.querySelectorAll("[data-timer-sec]").forEach((btn) => {
    btn.addEventListener("click", () => {
      start(Number(btn.dataset.timerSec) || 60);
    });
  });

  toggleBtn.addEventListener("click", () => {
    if (remainingSec <= 0) return;
    if (running) {
      running = false;
      stopInterval();
      paint();
    } else {
      start(remainingSec);
    }
  });

  resetBtn.addEventListener("click", () => {
    running = false;
    remainingSec = 0;
    stopInterval();
    paint();
  });

  window.addEventListener("beforeunload", stopInterval);
  paint();
})();
