"use strict";
const fs = require("node:fs");
const path = require("node:path");
function visibleBounds(saved, displays, preferred) {
  const display =
    displays.find((d) => d.id === preferred) ||
    displays.find(
      (d) =>
        saved &&
        saved.x >= d.workArea.x &&
        saved.x < d.workArea.x + d.workArea.width &&
        saved.y >= d.workArea.y &&
        saved.y < d.workArea.y + d.workArea.height,
    ) ||
    displays[0];
  const a = display.workArea;
  const finite = (v, f) => (Number.isFinite(v) ? Math.round(v) : f);
  const width = Math.min(a.width, Math.max(360, finite(saved?.width, 480))),
    height = Math.min(a.height, Math.max(520, finite(saved?.height, 760)));
  return {
    x: Math.max(
      a.x,
      Math.min(
        a.x + a.width - width,
        finite(saved?.x, a.x + a.width - width - 24),
      ),
    ),
    y: Math.max(
      a.y,
      Math.min(a.y + a.height - height, finite(saved?.y, a.y + 30)),
    ),
    width,
    height,
  };
}
class WindowState {
  constructor(file) {
    this.file = file;
    this.value = {
      alwaysOnTop: true,
      effectsEnabled: true,
      autoStart: false,
      displayId: null,
      pickerBounds: null,
      iconPosition: null,
      saveFile: null,
    };
    this.lastJson = null;
    try {
      const raw = fs.readFileSync(file, "utf8");
      const v = JSON.parse(raw);
      if (
        v.iconPosition &&
        ["x", "y"].every((k) => Number.isFinite(v.iconPosition[k]))
      )
        this.value.iconPosition = v.iconPosition;
      if (typeof v.alwaysOnTop === "boolean")
        this.value.alwaysOnTop = v.alwaysOnTop;
      if (typeof v.effectsEnabled === "boolean")
        this.value.effectsEnabled = v.effectsEnabled;
      if (typeof v.autoStart === "boolean")
        this.value.autoStart = v.autoStart;
      if (Number.isSafeInteger(v.displayId)) this.value.displayId = v.displayId;
      if (
        v.pickerBounds &&
        ["x", "y", "width", "height"].every((k) =>
          Number.isFinite(v.pickerBounds[k]),
        )
      )
        this.value.pickerBounds = v.pickerBounds;
      if (
        typeof v.saveFile === "string" &&
        v.saveFile.length <= 4096 &&
        path.isAbsolute(v.saveFile)
      )
        this.value.saveFile = v.saveFile;
      const canonical = JSON.stringify(this.value, null, 2);
      if (raw === canonical) this.lastJson = canonical;
    } catch (e) {
      if (e.code !== "ENOENT")
        console.warn("Window preferences unavailable:", e.message);
    }
  }
  update(patch) {
    const next = { ...this.value, ...patch };
    this.value = next;
    try {
      const json = JSON.stringify(next, null, 2);
      if (json === this.lastJson) return true;
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, json);
      fs.renameSync(tmp, this.file);
      this.lastJson = json;
    } catch (e) {
      console.error("Window preferences not saved:", e.message);
      return false;
    }
    return true;
  }
}
function iconBounds(saved, displays) {
  const point =
    saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)
      ? saved
      : null;
  const a = (
    displays.find(
      (d) =>
        point &&
        point.x >= d.workArea.x &&
        point.x < d.workArea.x + d.workArea.width &&
        point.y >= d.workArea.y &&
        point.y < d.workArea.y + d.workArea.height,
    ) || displays[0]
  ).workArea;
  return {
    x: Math.round(
      Math.max(
        a.x,
        Math.min(a.x + a.width - 72, point?.x ?? a.x + a.width - 96),
      ),
    ),
    y: Math.round(
      Math.max(a.y, Math.min(a.y + a.height - 72, point?.y ?? a.y + 80)),
    ),
    width: 72,
    height: 72,
  };
}
/* The launcher menu is smaller than the reading panel, so it clamps separately. */
function menuBounds(saved, displays, width = 360, height = 200) {
  const display =
    displays.find(
      (d) =>
        saved &&
        saved.x >= d.workArea.x &&
        saved.x < d.workArea.x + d.workArea.width &&
        saved.y >= d.workArea.y &&
        saved.y < d.workArea.y + d.workArea.height,
    ) || displays[0];
  const a = display.workArea;
  const w = Math.min(a.width, width),
    h = Math.min(a.height, height);
  return {
    x: Math.max(
      a.x,
      Math.min(a.x + a.width - w, Number.isFinite(saved?.x) ? Math.round(saved.x) : a.x + a.width - w - 24),
    ),
    y: Math.max(
      a.y,
      Math.min(a.y + a.height - h, Number.isFinite(saved?.y) ? Math.round(saved.y) : a.y + 30),
    ),
    width: w,
    height: h,
  };
}
module.exports = { visibleBounds, iconBounds, menuBounds, WindowState };
