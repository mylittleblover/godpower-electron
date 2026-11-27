"use strict";
/* A fixed classroom save file on disk. The renderer still owns classroom rules;
   this module only stores the same verified envelope that localStorage holds. */
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isUtf8 } = require("node:buffer");

const MAX_BYTES = 32 * 1024 * 1024;

function normalizeTarget(file) {
  if (typeof file !== "string" || !file.trim()) throw Error("INVALID_PATH");
  const raw = file.trim();
  // Reject relative input: silently resolving it against the process cwd would
  // put the classroom file somewhere the user never chose.
  if (!path.isAbsolute(raw)) throw Error("INVALID_PATH");
  const resolved = path.resolve(raw);
  if (path.extname(resolved).toLowerCase() !== ".json")
    throw Error("INVALID_EXTENSION");
  return resolved;
}

function parseReadBytes(bytes) {
  if (bytes.length > MAX_BYTES)
    return { ok: false, error: "存档文件过大，已拒绝读取" };
  if (!isUtf8(bytes))
    return { ok: false, error: "原文件包含无效UTF-8字节，未转换或覆盖" };
  try {
    const data = JSON.parse(bytes.toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw Error("存档不是对象");
    return {
      ok: true,
      present: true,
      data,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } catch (error) {
    return {
      ok: false,
      error: "存档文件无法解析：" + String(error.message || error),
    };
  }
}

class SaveFile {
  constructor({ root, fileName = "classroom-save.json" }) {
    this.root = root;
    this.defaultDir = path.join(root, "saves");
    this.defaultPath = path.join(this.defaultDir, fileName);
    this.file = this.defaultPath;
    this.pendingWrites = 0;
    this.pending = Promise.resolve();
  }
  formatInfo(target, stat) {
    return {
      path: target,
      directory: path.dirname(target),
      defaultPath: this.defaultPath,
      isDefault: target === this.defaultPath,
      exists: !!stat,
      bytes: stat ? stat.size : 0,
      modifiedAt: stat ? stat.mtimeMs : null,
    };
  }
  get info() {
    let stat = null;
    try {
      stat = fs.statSync(this.file);
    } catch {
      stat = null;
    }
    return this.formatInfo(this.file, stat);
  }
  async infoAsync() {
    await this.whenIdle();
    const target = this.file;
    let stat = null;
    try {
      stat = await fs.promises.stat(target);
    } catch {
      stat = null;
    }
    return this.formatInfo(target, stat);
  }
  read() {
    let bytes;
    try {
      bytes = fs.readFileSync(this.file);
    } catch (error) {
      if (error.code === "ENOENT")
        return { ok: true, present: false, data: null };
      return { ok: false, error: String(error.message || error) };
    }
    return parseReadBytes(bytes);
  }
  async readAsync() {
    await this.whenIdle();
    let bytes;
    try {
      bytes = await fs.promises.readFile(this.file);
    } catch (error) {
      if (error.code === "ENOENT")
        return { ok: true, present: false, data: null };
      return { ok: false, error: String(error.message || error) };
    }
    return parseReadBytes(bytes);
  }
  async readSource() {
    await this.whenIdle();
    try {
      const bytes=await fs.promises.readFile(this.file);
      if(!isUtf8(bytes))return {ok:false,present:true,error:"原文件包含无效UTF-8字节，未转换或覆盖"};
      if(bytes.length>MAX_BYTES)return {ok:false,error:"原始存档超过读取上限"};
      return {ok:true,present:true,sourceText:bytes.toString("utf8"),bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};
    } catch(error) {
      if(error.code==="ENOENT")return {ok:true,present:false};
      return {ok:false,error:String(error.message||error)};
    }
  }
  whenIdle() {
    return this.pending;
  }
  write(payload) {
    let bytes;
    try {
      const text = JSON.stringify(payload);
      if (typeof text !== "string") throw TypeError("存档不是可序列化值");
      if (text.length > MAX_BYTES)
        return Promise.resolve({
          ok: false,
          error: "存档体积超出上限，未写入",
        });
      bytes = Buffer.from(text, "utf8");
      if (bytes.length > MAX_BYTES)
        return Promise.resolve({
          ok: false,
          error: "存档体积超出上限，未写入",
        });
    } catch (error) {
      return Promise.resolve({
        ok: false,
        error: "存档无法序列化：" + String(error.message || error),
      });
    }
    // Snapshot both bytes and target at acceptance. One FIFO prevents .tmp
    // collisions and an older save replacing a newer classroom snapshot.
    const target = this.file;
    this.pendingWrites++;
    const run = async () => {
      const tmp = `${target}.tmp`;
      try {
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(tmp, bytes);
        const readback = await fs.promises.readFile(tmp);
        if (!readback.equals(bytes)) throw Error("写入后校验不一致");
        await fs.promises.rename(tmp, target);
        const stat = await fs.promises.stat(target);
        return {
          ok: true,
          bytes: bytes.length,
          info: this.formatInfo(target, stat),
        };
      } catch (error) {
        let message = String(error.message || error);
        try {
          await fs.promises.rm(tmp, { force: true });
        } catch (cleanup) {
          message +=
            "；临时文件清理失败：" + String(cleanup.message || cleanup);
        }
        return { ok: false, error: message };
      } finally {
        this.pendingWrites--;
      }
    };
    this.pending = this.pending.then(run, run);
    return this.pending;
  }
  choose(file) {
    const target = normalizeTarget(file);
    let stat = null;
    try {
      stat = fs.statSync(target);
    } catch {
      stat = null;
    }
    if (stat && !stat.isFile()) throw Error("目标不是文件");
    // Never adopt a different file silently: reading happens on next load.
    this.file = target;
    return this.formatInfo(target, stat);
  }
  reset() {
    this.file = this.defaultPath;
    return this.info;
  }
}

module.exports = { SaveFile, normalizeTarget, MAX_BYTES };
