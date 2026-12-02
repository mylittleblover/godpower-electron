"use strict";
const URLS = Object.freeze({
  main: "classroom://app/index.html",
  picker: "classroom://picker/index.html",
  effect: "classroom://effect/index.html",
});
/* Ten distinct reveal presentations. The host picks one per reveal at random;
   the renderer maps each to a pure-CSS layer. */
const EFFECT_STYLES = Object.freeze([
  "aurora",
  "burst",
  "ripple",
  "starlight",
  "spotlight",
  "confetti",
  "vortex",
  "prism",
  "bloom",
  "comet",
]);
function pickEffectStyle(requested, random = Math.random) {
  if (EFFECT_STYLES.includes(requested)) return requested;
  return EFFECT_STYLES[Math.floor(random() * EFFECT_STYLES.length)];
}
const modes = ["individual", "group", "two_tier"],
  phases = ["idle", "preparing", "rolling", "settling", "revealed"];
const text = (v, max = 500) => {
  if (typeof v !== "string" || v.length > max) throw Error("INVALID_TEXT");
  return v;
};
const integer = (v) => {
  if (!Number.isSafeInteger(v)) throw Error("INVALID_INTEGER");
  return v;
};
const color = (v) =>
  typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : "#0f766e";
function authorize(event, win, url) {
  return (
    !!win &&
    !win.isDestroyed() &&
    event.sender === win.webContents &&
    event.senderFrame === event.sender.mainFrame &&
    event.senderFrame.url === url
  );
}
function validateCommand(action, p = {}) {
  if (!p || typeof p !== "object" || Array.isArray(p))
    throw Error("INVALID_PAYLOAD");
  const fields = {
    start: [],
    stop: [],
    cancel: [],
    mode: ["mode"],
    antiRepeat: ["enabled"],
    preselect: ["groupId"],
    resetPool: [],
    score: ["delta", "resultId"],
    pickerDraw: ["resultId"],
    pickerUse: ["resultId"],
    handSelect: ["groupId"],
    handJudge: ["groupId", "selectionId", "correct"],
    handScore: ["groupId", "selectionId", "delta"],
    handDraw: ["groupId", "selectionId"],
    handUse: ["groupId", "selectionId"],
    handCancel: ["groupId", "selectionId"],
  }[action];
  if (
    !fields ||
    Object.keys(p).some((k) => !fields.includes(k)) ||
    Object.keys(p).length !== fields.length
  )
    throw Error("INVALID_COMMAND");
  if (action === "mode" && !modes.includes(p.mode)) throw Error("INVALID_MODE");
  if (action === "antiRepeat" && typeof p.enabled !== "boolean")
    throw Error("INVALID_BOOLEAN");
  if (action === "preselect") integer(p.groupId);
  if (action === "handSelect") integer(p.groupId);
  if (
    action === "handJudge" ||
    action === "handScore" ||
    action === "handDraw" ||
    action === "handUse" ||
    action === "handCancel"
  ) {
    integer(p.groupId);
    text(p.selectionId, 120);
    if (action === "handJudge" && typeof p.correct !== "boolean")
      throw Error("INVALID_BOOLEAN");
    if (action === "handScore") {
      integer(p.delta);
      if (!p.delta) throw Error("INVALID_SCORE");
    }
  }
  if (action === "score") {
    integer(p.delta);
    if (!p.delta) throw Error("INVALID_SCORE");
    text(p.resultId, 120);
  }
  if (action === "pickerDraw" || action === "pickerUse") {
    text(p.resultId, 120);
  }
  return Object.fromEntries(fields.map((k) => [k, p[k]]));
}
const DATA_URL_CACHE_MAX = 128;
const AVATAR_FLAG = 1;
const ICON_FLAG = 2;
const validatedDataUrls = new Map();
const AVATAR_DATA_URL_RE = /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/;
const ICON_DATA_URL_RE =
  /^data:image\/(?:png|webp|jpeg|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
function rememberValidatedDataUrl(value, flags) {
  const existing = validatedDataUrls.get(value) || 0;
  if (existing) validatedDataUrls.delete(value);
  else if (validatedDataUrls.size >= DATA_URL_CACHE_MAX)
    validatedDataUrls.delete(validatedDataUrls.keys().next().value);
  validatedDataUrls.set(value, existing | flags);
}
function avatarDataUrl(value) {
  if (typeof value !== "string" || !value || value.length > 180000) return "";
  const cached = validatedDataUrls.get(value);
  if (cached && cached & AVATAR_FLAG) {
    validatedDataUrls.delete(value);
    validatedDataUrls.set(value, cached);
    return value;
  }
  if (!AVATAR_DATA_URL_RE.test(value)) return "";
  rememberValidatedDataUrl(value, AVATAR_FLAG | ICON_FLAG);
  return value;
}
function iconDataUrl(value) {
  if (typeof value !== "string" || !value || value.length > 400000) return "";
  const cached = validatedDataUrls.get(value);
  if (cached && cached & ICON_FLAG) {
    validatedDataUrls.delete(value);
    validatedDataUrls.set(value, cached);
    return value;
  }
  if (!ICON_DATA_URL_RE.test(value)) return "";
  rememberValidatedDataUrl(value, ICON_FLAG);
  return value;
}
function sameSaveContext(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.saveId === b.saveId && a.generation === b.generation;
}
function sanitizeSnapshot(s) {
  if (
    !s ||
    s.protocolVersion !== 1 ||
    !phases.includes(s.phase) ||
    !modes.includes(s.mode) ||
    !Array.isArray(s.groups) ||
    s.groups.length > 1000 ||
    !Array.isArray(s.slots) ||
    s.slots.length !== 6 ||
    !Array.isArray(s.history) ||
    s.history.length > 30
  )
    throw Error("INVALID_SNAPSHOT");
  let saveContext = null;
  if (s.saveContext != null) {
    if (
      typeof s.saveContext.saveId !== "string" ||
      !/^save-[A-Za-z0-9_-]{1,96}$/.test(s.saveContext.saveId) ||
      !Number.isSafeInteger(s.saveContext.generation) ||
      s.saveContext.generation < 0
    )
      throw Error("INVALID_SAVE_CONTEXT");
    saveContext = {
      saveId: s.saveContext.saveId,
      generation: s.saveContext.generation,
    };
  }
  const groups = s.groups.map((g, index) => ({
    id: integer(g.id),
    groupNo: Number.isSafeInteger(g.groupNo) && g.groupNo > 0 ? g.groupNo : index + 1,
    name: text(g.name),
    color: color(g.color),
    members: integer(g.members),
    score: integer(g.score),
  }));
  const groupIds = new Set(groups.map((g) => g.id));
  const itemsEnabled = s.itemsEnabled !== false;
  let result = null;
  if (s.result) {
    const r = s.result;
    if (!groupIds.has(r.groupId) || !modes.includes(r.mode))
      throw Error("INVALID_RESULT");
    const rawCount = Number.isSafeInteger(r.inventoryCount) ? r.inventoryCount : 0;
    const rawCharges = Number.isSafeInteger(r.mainItemCharges) ? r.mainItemCharges : 0;
    result = {
      id: text(r.id, 120),
      mode: r.mode,
      groupId: integer(r.groupId),
      groupName: text(r.groupName),
      groupAvatarDataUrl: avatarDataUrl(r.groupAvatarDataUrl),
      groupNo: integer(r.groupNo),
      color: color(r.color),
      score: integer(r.score),
      name: text(r.name),
      number: r.number == null ? null : text(String(r.number), 40),
      memberName: r.memberName == null ? null : text(r.memberName),
      avatarDataUrl: avatarDataUrl(r.avatarDataUrl),
      inventoryCount: Math.min(3, Math.max(0, rawCount)),
      canDraw: itemsEnabled && r.canDraw === true,
      drawReason: typeof r.drawReason === "string" ? text(r.drawReason, 80) : "",
      canUse: itemsEnabled && r.canUse === true,
      useLabel: typeof r.useLabel === "string" ? text(r.useLabel, 80) : "",
      mainItemKey: typeof r.mainItemKey === "string" ? text(r.mainItemKey, 40) : "",
      mainItemName: typeof r.mainItemName === "string" ? text(r.mainItemName, 80) : "",
      mainItemCharges: Math.min(99, Math.max(0, rawCharges)),
    };
  }
  const effects = s.effects || {};
  const hand = s.hand || {};
  const handGroupId =
    Number.isSafeInteger(hand.groupId) && groupIds.has(hand.groupId)
      ? hand.groupId
      : null;
  return {
    protocolVersion: 1,
    saveContext,
    theme: s.theme === "marx" ? "marx" : "classic",
    itemsEnabled,
    tooltipsEnabled: s.tooltipsEnabled !== false,
    lessonActive: Boolean(s.lessonActive),
    phase: s.phase,
    mode: s.mode,
    antiRepeat: !!s.antiRepeat,
    preselectedGroupIds: (Array.isArray(s.preselectedGroupIds)
      ? s.preselectedGroupIds
      : []
    ).filter((x) => Number.isSafeInteger(x) && groupIds.has(x)),
    remaining: text(s.remaining || ""),
    preview: {
      group: text(s.preview?.group || ""),
      student: text(s.preview?.student || ""),
    },
    groups,
    result,
    hand: {
      selectionId:
        handGroupId !== null ? text(hand.selectionId || "", 120) : null,
      groupId: handGroupId,
      correct: typeof hand.correct === "boolean" ? hand.correct : null,
      phase: [
        "CLOSED",
        "SELECT_GROUP",
        "JUDGE",
        "REWARD_CHOICE",
        "SCORE",
        "DRAW",
        "USE",
      ].includes(hand.phase)
        ? hand.phase
        : handGroupId === null
          ? "CLOSED"
          : hand.correct === true
            ? "REWARD_CHOICE"
            : hand.correct === false
              ? "SELECT_GROUP"
              : "JUDGE",
      rewardComplete: hand.rewardComplete === true,
      motionEnabled: hand.motionEnabled !== false,
      avatarDataUrl:
        handGroupId !== null ? avatarDataUrl(hand.avatarDataUrl) : "",
      canScore:
        handGroupId !== null &&
        hand.correct === true &&
        hand.rewardComplete !== true &&
        hand.canScore !== false,
      itemRewarded: handGroupId !== null && hand.itemRewarded === true,
      busy: hand.busy === true,
      inventoryCount:
        handGroupId === null
          ? 0
          : Math.min(3, Math.max(0, integer(hand.inventoryCount || 0))),
      canDraw:
        handGroupId !== null &&
        hand.correct === true &&
        hand.rewardComplete !== true &&
        hand.canDraw === true,
      canUse:
        handGroupId !== null &&
        hand.correct === true &&
        hand.rewardComplete !== true &&
        hand.canUse === true,
      mainItemName:
        handGroupId !== null ? text(hand.mainItemName || "", 120) : "",
      itemName: handGroupId !== null ? text(hand.itemName || "", 120) : "",
      itemIcon: handGroupId !== null ? iconDataUrl(hand.itemIcon) : "",
    },
    slots: s.slots.map((n) => {
      integer(n);
      if (!n) throw Error("INVALID_SLOT");
      return n;
    }),
    history: s.history.map((x) => ({
      text: text(x.text, 2000),
      time: integer(x.time),
    })),
    locked: !!s.locked,
    unsaved: !!s.unsaved,
    effects: {
      enabled: effects.enabled === true,
      style: pickEffectStyle(effects.style),
      duration: [1200, 1800, 2600, 3600].includes(effects.duration)
        ? effects.duration
        : 1800,
    },
  };
}
/* Item cinematics cross the IPC boundary as bounded plain data. Anything not
   matched here is dropped, so a renderer cannot inject markup or remote URLs. */
function sanitizeItemFx(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const name = (v, max = 80) =>
    typeof v === "string" && v.length <= max ? v : "";
  const targets = Array.isArray(value.targets)
    ? value.targets.slice(0, 16)
    : [];
  if (!targets.length) return null;
  return {
    key: name(value.key, 40),
    caster: name(value.caster),
    casterAvatarDataUrl: avatarDataUrl(value.casterAvatarDataUrl),
    itemName: name(value.itemName),
    icon: iconDataUrl(value.icon),
    targets: targets.map((target) => ({
      name: name(target?.name),
      avatarDataUrl: avatarDataUrl(target?.avatarDataUrl),
      delta: Number.isSafeInteger(target?.delta) ? target.delta : 0,
      blocked: target?.blocked === true,
      effectChanged: target?.effectChanged === true,
      status: name(target?.status, 200),
    })),
  };
}
function sanitizeItemDrawFx(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const name = (v, max = 80) =>
    typeof v === "string" && v.length <= max ? v : "";
  const key = name(value.key, 40);
  const itemName = name(value.itemName);
  if (!key && !itemName) return null;
  const rawReel = Array.isArray(value.reelIcons)
    ? value.reelIcons.slice(0, 12)
    : [];
  const reelIcons = [];
  for (const entry of rawReel) {
    const clean = iconDataUrl(entry);
    if (clean) reelIcons.push(clean);
  }
  return {
    groupName: name(value.groupName),
    groupAvatarDataUrl: avatarDataUrl(value.groupAvatarDataUrl),
    key,
    itemName: itemName || key,
    icon: iconDataUrl(value.icon),
    reelIcons,
  };
}
module.exports = {
  URLS,
  authorize,
  validateCommand,
  sanitizeSnapshot,
  sanitizeItemFx,
  sanitizeItemDrawFx,
  sameSaveContext,
  EFFECT_STYLES,
  pickEffectStyle,
};
