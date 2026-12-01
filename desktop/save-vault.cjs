"use strict";
/* Immutable resources/revisions are staged first. index.json is the sole commit
   point, so a failed publication can never replace the prior classroom. */
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const MAX_BYTES = 128 * 1024 * 1024;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const clone = (v) => JSON.parse(JSON.stringify(v));
const fail = (code, message = code) => {
  throw Object.assign(Error(message), { code });
};
const digestId = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validSaveId = (value) =>
  typeof value === "string" && /^save-[A-Za-z0-9_-]{1,96}$/.test(value);
const uid = (v) =>
  typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const sameStat = (a, b) =>
  !!a &&
  !!b &&
  a.mtimeMs === b.mtimeMs &&
  a.size === b.size &&
  a.ctimeMs === b.ctimeMs &&
  a.ino === b.ino;
const statMeta = (stat) => ({
  mtimeMs: stat.mtimeMs,
  size: stat.size,
  ctimeMs: stat.ctimeMs,
  ino: stat.ino,
});
function cloneIndex(index) {
  const { trashedEntries, ...rest } = index;
  const entries = index.entries.map((e) => ({ ...e }));
  const imports = {};
  for (const [k, v] of Object.entries(index.imports)) {
    imports[k] =
      v && typeof v === "object"
        ? {
            ...v,
            ...(Array.isArray(v.saveIds) ? { saveIds: [...v.saveIds] } : {}),
          }
        : v;
  }
  const out = { ...rest, entries, imports };
  if (Array.isArray(trashedEntries)) {
    out.trashedEntries = trashedEntries.map((e) => ({ ...e }));
  } else if (trashedEntries !== undefined) {
    out.trashedEntries = trashedEntries;
  }
  return out;
}
const emptyIndex = () => ({
  kind: "godpower.save-index",
  schemaVersion: 2,
  revision: 0,
  generation: 0,
  activeSaveId: null,
  entries: [],
  imports: {},
});
class SaveVault {
  constructor({ root, schema }) {
    if (!schema?.validateV2 || !path.isAbsolute(root))
      throw Error("INVALID_VAULT_CONFIGURATION");
    this.root = root;
    this.schema = schema;
    this.pending = Promise.resolve();
    this.pendingWrites = 0;
    this.saveAssetRefs = new Map();
    this.assetOwners = new Map();
    this.verifiedAssets = new Map();
    this.verifiedDocuments = new Map();
    this.indexCache = null;
    this.knownDirs = new Set();
  }
  recordSaveAssets(saveId, contentHash, assetReferences) {
    this.evictSaveAssets(saveId);
    const refs = new Set(Array.isArray(assetReferences) ? assetReferences : []);
    this.saveAssetRefs.set(saveId, { contentHash, refs });
    for (const id of refs) {
      let owners = this.assetOwners.get(id);
      if (!owners) {
        owners = new Set();
        this.assetOwners.set(id, owners);
      }
      owners.add(saveId);
    }
  }
  evictSaveAssets(saveId) {
    const prev = this.saveAssetRefs.get(saveId);
    if (!prev) return;
    for (const id of prev.refs) {
      const owners = this.assetOwners.get(id);
      if (owners) {
        owners.delete(saveId);
        if (!owners.size) this.assetOwners.delete(id);
      }
    }
    this.saveAssetRefs.delete(saveId);
  }
  reconcileAssetCache(entries) {
    const activeBySave = new Map(entries.map((e) => [e.saveId, e.contentHash]));
    for (const [saveId, cached] of this.saveAssetRefs) {
      if (activeBySave.get(saveId) !== cached.contentHash) {
        this.evictSaveAssets(saveId);
      }
    }
  }
  async recordVerifiedDocument(saveId, entry) {
    const file = path.join(
      this.root,
      "documents",
      saveId,
      entry.contentHash + ".json",
    );
    try {
      const stat = await this.statOptional(file);
      if (stat && stat.size === entry.bytes) {
        this.verifiedDocuments.set(saveId, {
          contentHash: entry.contentHash,
          revision: entry.revision,
          bytes: entry.bytes,
          ...statMeta(stat),
        });
      } else {
        this.verifiedDocuments.delete(saveId);
      }
    } catch {
      this.verifiedDocuments.delete(saveId);
    }
  }
  whenIdle() {
    return this.pending;
  }
  enqueue(operation, { write = true } = {}) {
    if (write) this.pendingWrites++;
    const run = async () => {
      try {
        return await operation();
      } catch (error) {
        return {
          ok: false,
          code: error.code || error.name || "STORAGE_ERROR",
          message: error.message,
        };
      } finally {
        if (write) this.pendingWrites--;
      }
    };
    this.pending = this.pending.then(run, run);
    return this.pending;
  }
  async statOptional(file) {
    try {
      return await fs.stat(file);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  async readOptional(file) {
    try {
      return await fs.readFile(file);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  async ensureDir(dir) {
    if (this.knownDirs.has(dir)) return;
    await fs.mkdir(dir, { recursive: true });
    this.knownDirs.add(dir);
  }
  assertIndex(index) {
    if (typeof this.schema.assertIndex === "function") {
      this.schema.assertIndex(index);
    } else if (typeof this.schema.safeTree === "function") {
      if (
        !index ||
        typeof index !== "object" ||
        Array.isArray(index) ||
        index.kind !== "godpower.save-index" ||
        index.schemaVersion !== 2
      )
        throw new TypeError("invalid save index");
      this.schema.safeTree(index);
      if (
        !Number.isSafeInteger(index.revision) ||
        index.revision < 0 ||
        !Number.isSafeInteger(index.generation) ||
        index.generation < 0
      )
        throw new TypeError("invalid index revision/generation");
      if (!Array.isArray(index.entries))
        throw new TypeError("index entry must be an array");
      const ids = new Set();
      for (const e of index.entries) {
        if (
          !e ||
          typeof e !== "object" ||
          Array.isArray(e) ||
          !uid(e.saveId) ||
          ids.has(e.saveId)
        )
          throw new TypeError("invalid or duplicate index entry identity");
        ids.add(e.saveId);
      }
      const trashed = index.trashedEntries || [];
      if (!Array.isArray(trashed))
        throw new TypeError("trashed entry must be an array");
      const trashedIds = new Set();
      for (const e of trashed) {
        if (
          !e ||
          typeof e !== "object" ||
          Array.isArray(e) ||
          !uid(e.saveId) ||
          trashedIds.has(e.saveId)
        )
          throw new TypeError("invalid or duplicate trashed entry identity");
        trashedIds.add(e.saveId);
      }
      for (const id of trashedIds)
        if (ids.has(id))
          throw new TypeError("save cannot be active and trashed");
      for (const e of [...index.entries, ...trashed])
        if (
          !Number.isSafeInteger(e.revision) ||
          e.revision < 1 ||
          typeof e.name !== "string"
        )
          throw new TypeError("invalid index entry");
      if (index.activeSaveId !== null && !ids.has(index.activeSaveId))
        throw new TypeError("active save is missing");
    } else {
      this.schema.validateIndex(index);
    }
    // Paths are always reconstructed; never trust a path from a renderer or index.
    for (const e of [...index.entries, ...(index.trashedEntries || [])])
      if (!validSaveId(e.saveId) || !digestId(e.contentHash))
        fail("INVALID_INDEX_ENTRY");
    if (
      !index.imports ||
      typeof index.imports !== "object" ||
      Array.isArray(index.imports)
    )
      fail("INVALID_IMPORT_RECEIPTS");
    return index;
  }
  async readIndex() {
    const file = path.join(this.root, "index.json");
    let stat;
    try {
      stat = await this.statOptional(file);
    } catch (error) {
      this.indexCache = null;
      throw error;
    }
    if (!stat) {
      this.indexCache = null;
      return emptyIndex();
    }
    if (this.indexCache && sameStat(stat, this.indexCache)) {
      return cloneIndex(this.indexCache.index);
    }
    this.indexCache = null;
    const bytes = await this.readOptional(file);
    if (!bytes) return emptyIndex();
    const index = this.assertIndex(JSON.parse(bytes.toString("utf8")));
    if (bytes.length === stat.size) {
      this.indexCache = {
        ...statMeta(stat),
        index: cloneIndex(index),
      };
    }
    return index;
  }
  async atomicWrite(file, bytes) {
    if (bytes.length > MAX_BYTES) fail("SIZE_LIMIT");
    const dir = path.dirname(file);
    await this.ensureDir(dir);
    const temporary = file + "." + randomUUID() + ".tmp";
    try {
      let handle;
      try {
        handle = await fs.open(temporary, "wx");
      } catch (error) {
        if (error.code === "ENOENT" && this.knownDirs.has(dir)) {
          this.knownDirs.clear();
          await this.ensureDir(dir);
          handle = await fs.open(temporary, "wx");
        } else {
          throw error;
        }
      }
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const readback = await fs.readFile(temporary);
      if (!readback.equals(bytes)) fail("VERIFY_FAILED");
      await fs.rename(temporary, file);
    } catch (error) {
      if (error.code === "ENOENT") this.knownDirs.clear();
      try {
        await fs.rm(temporary, { force: true });
      } catch (cleanup) {
        throw new AggregateError(
          [error, cleanup],
          "write and temporary cleanup failed",
        );
      }
      throw error;
    }
  }
  async publish(index) {
    this.indexCache = null;
    this.assertIndex(index);
    const file = path.join(this.root, "index.json");
    const bytes = Buffer.from(JSON.stringify(index));
    await this.atomicWrite(file, bytes);
    try {
      const stat = await this.statOptional(file);
      if (stat && stat.size === bytes.length) {
        this.indexCache = {
          ...statMeta(stat),
          index: cloneIndex(index),
        };
      }
    } catch {
      this.indexCache = null;
    }
  }
  async immutable(file, bytes) {
    const old = await this.readOptional(file);
    if (old) {
      if (!old.equals(bytes)) fail("IMMUTABLE_CONTENT_CONFLICT");
      return;
    }
    await this.atomicWrite(file, bytes);
  }
  async stageDocument(doc) {
    const bytes = Buffer.from(JSON.stringify(doc)),
      contentHash = hash(bytes);
    await this.immutable(
      path.join(this.root, "documents", doc.saveId, contentHash + ".json"),
      bytes,
    );
    return {
      saveId: doc.saveId,
      name: doc.name,
      revision: doc.revision,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      contentHash,
      bytes: bytes.length,
    };
  }
  async readDocument(index, saveId) {
    if (!validSaveId(saveId)) fail("INVALID_SAVE_ID");
    const entry = index.entries.find((e) => e.saveId === saveId);
    if (!entry) fail("SAVE_NOT_FOUND");
    const file = path.join(
      this.root,
      "documents",
      saveId,
      entry.contentHash + ".json",
    );
    let bytes;
    let doc;
    try {
      bytes = await fs.readFile(file);
      if (hash(bytes) !== entry.contentHash || bytes.length !== entry.bytes)
        fail("DOCUMENT_INTEGRITY_FAILED");
      // Parsed file bytes are already an owned value; retain all schema checks
      // without serializing and parsing the same complete document again.
      const validate = this.schema.assertV2 || this.schema.validateV2;
      doc = validate(JSON.parse(bytes.toString("utf8")));
      if (doc.saveId !== saveId || doc.revision !== entry.revision)
        fail("REVISION_INTEGRITY_FAILED");
    } catch (error) {
      this.verifiedDocuments.delete(saveId);
      throw error;
    }
    this.recordSaveAssets(saveId, entry.contentHash, doc.assetReferences);
    try {
      const stat = await this.statOptional(file);
      if (stat && stat.size === bytes.length) {
        this.verifiedDocuments.set(saveId, {
          contentHash: entry.contentHash,
          revision: entry.revision,
          bytes: entry.bytes,
          ...statMeta(stat),
        });
      } else {
        this.verifiedDocuments.delete(saveId);
      }
    } catch {
      this.verifiedDocuments.delete(saveId);
    }
    return doc;
  }
  async stageAssets(assets) {
    for (const asset of assets) {
      if (
        !asset ||
        typeof asset.dataBase64 !== "string" ||
        !/^image\/(png|jpeg|webp)$/.test(asset.mimeType)
      )
        fail("INVALID_ASSET");
      const bytes = Buffer.from(asset.dataBase64, "base64"),
        sha256 = hash(bytes);
      if (
        asset.resourceId !== "asset-" + sha256 ||
        asset.sha256 !== sha256 ||
        asset.byteLength !== bytes.length
      )
        fail("ASSET_DIGEST_MISMATCH");
      const file = path.join(this.root, "assets", sha256 + ".json");
      const payload = Buffer.from(
        JSON.stringify({
          resourceId: asset.resourceId,
          mimeType: asset.mimeType,
          sha256,
          byteLength: bytes.length,
          dataBase64: bytes.toString("base64"),
        }),
      );
      try {
        await this.immutable(file, payload);
      } catch (error) {
        this.verifiedAssets.delete(asset.resourceId);
        throw error;
      }
      try {
        const stat = await this.statOptional(file);
        if (stat && stat.size === payload.length) {
          this.verifiedAssets.set(asset.resourceId, statMeta(stat));
        }
      } catch {
        this.verifiedAssets.delete(asset.resourceId);
      }
    }
  }
  async requireAssets(doc) {
    const refs = doc.assetReferences;
    if (!refs.length) return;
    await Promise.all(
      refs.map(async (id) => {
        const file = path.join(this.root, "assets", id.slice(6) + ".json");
        const stat = await this.statOptional(file);
        if (!stat) {
          this.verifiedAssets.delete(id);
          fail("MISSING_ASSET", id);
        }
        const cached = this.verifiedAssets.get(id);
        if (cached && sameStat(stat, cached)) return;
        this.verifiedAssets.delete(id);
        const bytes = await this.readOptional(file);
        if (!bytes) fail("MISSING_ASSET", id);
        const asset = JSON.parse(bytes.toString("utf8"));
        if (
          asset.resourceId !== id ||
          hash(Buffer.from(asset.dataBase64, "base64")) !== id.slice(6)
        )
          fail("ASSET_INTEGRITY_FAILED");
        if (bytes.length === stat.size) {
          this.verifiedAssets.set(id, statMeta(stat));
        }
      }),
    );
  }
  list() {
    return this.enqueue(
      async () => ({
        ok: true,
        index: await this.readIndex(),
      }),
      { write: false },
    );
  }
  load(saveId) {
    return this.enqueue(
      async () => ({
        ok: true,
        document: await this.readDocument(await this.readIndex(), saveId),
      }),
      { write: false },
    );
  }
  importPreview(
    preview,
    { activate = false, forceCopy = false, owned = false } = {},
  ) {
    // Snapshot at acceptance, before the caller can mutate the message payload.
    let input;
    if (owned) {
      if (preview === undefined) {
        return Promise.resolve({
          ok: false,
          code: "INVALID_IMPORT",
          message: "preview is required",
        });
      }
      input = preview;
    } else {
      try {
        input = clone(preview);
      } catch (error) {
        return Promise.resolve({
          ok: false,
          code: "INVALID_IMPORT",
          message: error.message,
        });
      }
    }
    return this.enqueue(async () => {
      this.schema.safeTree(input);
      if (
        typeof input.sourceText !== "string" ||
        Buffer.byteLength(input.sourceText) > MAX_BYTES ||
        hash(input.sourceText) !== input.sourceDigest
      )
        fail("SOURCE_DIGEST_MISMATCH");
      if (!Array.isArray(input.documents) || !input.documents.length)
        fail("INVALID_IMPORT");
      const validate = this.schema.assertV2 || this.schema.validateV2;
      const docs = input.documents.map((d) => validate(d));
      if (new Set(docs.map((d) => d.saveId)).size !== docs.length)
        fail("DUPLICATE_SAVE_ID");
      const index = await this.readIndex();
      const hasPriorReceipt = Object.hasOwn(index.imports, input.sourceDigest);
      if (hasPriorReceipt && !forceCopy)
        return {
          ok: true,
          idempotent: true,
          saveIds: index.imports[input.sourceDigest].saveIds,
        };
      const existingIds = new Set(
        [...index.entries, ...(index.trashedEntries || [])].map(
          (e) => e.saveId,
        ),
      );
      for (const doc of docs)
        if (existingIds.has(doc.saveId)) fail("SAVE_ALREADY_EXISTS");
      await this.stageAssets(input.assets || []);
      const staged = [];
      for (const doc of docs) {
        await this.requireAssets(doc);
        const entry = await this.stageDocument(doc);
        index.entries.push(entry);
        staged.push([doc, entry]);
      }
      await this.immutable(
        path.join(this.root, "sources", input.sourceDigest + ".json"),
        Buffer.from(input.sourceText),
      );
      if (!hasPriorReceipt) {
        index.imports[input.sourceDigest] = {
          saveIds: docs.map((d) => d.saveId),
          createdAt: new Date().toISOString(),
        };
      }
      if (activate && index.activeSaveId !== docs[0].saveId) {
        index.activeSaveId = docs[0].saveId;
        index.generation++;
      }
      index.revision++;
      await this.publish(index);
      for (const [doc, entry] of staged) {
        this.recordSaveAssets(
          doc.saveId,
          entry.contentHash,
          doc.assetReferences,
        );
        await this.recordVerifiedDocument(doc.saveId, entry);
      }
      return {
        ok: true,
        idempotent: false,
        index,
        saveIds: docs.map((d) => d.saveId),
      };
    });
  }
  commit(
    saveId,
    expectedRevision,
    document,
    { expectedGeneration, assets = [], owned = false } = {},
  ) {
    let snapshot;
    if (owned) {
      if (document === undefined) {
        return Promise.resolve({
          ok: false,
          code: "INVALID_SAVE",
          message: "document is required",
        });
      }
      snapshot = { document, assets };
    } else {
      try {
        snapshot = clone({ document, assets });
      } catch (error) {
        return Promise.resolve({
          ok: false,
          code: "INVALID_SAVE",
          message: error.message,
        });
      }
    }
    return this.enqueue(async () => {
      const index = await this.readIndex();
      if (
        expectedGeneration !== undefined &&
        index.generation !== expectedGeneration
      )
        fail("GENERATION_CONFLICT");
      if (!validSaveId(saveId)) fail("INVALID_SAVE_ID");
      const currentEntry = index.entries.find((e) => e.saveId === saveId);
      if (!currentEntry) fail("SAVE_NOT_FOUND");
      const cachedDoc = this.verifiedDocuments.get(saveId);
      let currentRevision;
      if (
        cachedDoc &&
        cachedDoc.contentHash === currentEntry.contentHash &&
        cachedDoc.revision === currentEntry.revision &&
        cachedDoc.bytes === currentEntry.bytes
      ) {
        const docFile = path.join(
          this.root,
          "documents",
          saveId,
          currentEntry.contentHash + ".json",
        );
        const stat = await this.statOptional(docFile);
        if (stat && sameStat(stat, cachedDoc)) {
          currentRevision = cachedDoc.revision;
        } else {
          this.verifiedDocuments.delete(saveId);
        }
      }
      if (currentRevision === undefined) {
        const old = await this.readDocument(index, saveId);
        currentRevision = old.revision;
      }
      if (currentRevision !== expectedRevision) fail("REVISION_CONFLICT");
      if (
        !snapshot.document ||
        typeof snapshot.document !== "object" ||
        snapshot.document.saveId !== saveId ||
        snapshot.document.revision !== expectedRevision
      )
        fail("INVALID_REVISION");
      const validate = this.schema.assertV2 || this.schema.validateV2;
      const doc = validate({
        ...snapshot.document,
        revision: expectedRevision + 1,
        updatedAt: new Date().toISOString(),
      });
      await this.stageAssets(snapshot.assets);
      await this.requireAssets(doc);
      const entry = await this.stageDocument(doc);
      index.entries = index.entries.map((e) =>
        e.saveId === saveId ? entry : e,
      );
      index.revision++;
      await this.publish(index);
      this.recordSaveAssets(saveId, entry.contentHash, doc.assetReferences);
      await this.recordVerifiedDocument(saveId, entry);
      void this.pruneOldRevisions(saveId, entry.contentHash);
      return { ok: true, document: doc, index };
    });
  }
  async pruneOldRevisions(saveId, activeHash, maxKeep = 8) {
    try {
      const dir = path.join(this.root, "documents", saveId);
      const names = await fs.readdir(dir);
      const keepFile = activeHash + ".json";
      const candidates = names.filter(
        (n) => n.endsWith(".json") && n !== keepFile,
      );
      if (candidates.length <= maxKeep) return;
      const stamped = await Promise.all(
        candidates.map(async (name) => {
          const file = path.join(dir, name);
          const stat = await this.statOptional(file);
          return stat ? { file, mtimeMs: stat.mtimeMs } : null;
        }),
      );
      const stale = stamped
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(maxKeep);
      await Promise.all(
        stale.map((item) => fs.unlink(item.file).catch(() => {})),
      );
    } catch (_) {}
  }
  switchActive(saveId, { expectedGeneration } = {}) {
    return this.enqueue(async () => {
      const index = await this.readIndex();
      if (
        expectedGeneration !== undefined &&
        index.generation !== expectedGeneration
      )
        fail("GENERATION_CONFLICT");
      const doc = await this.readDocument(index, saveId);
      if (index.activeSaveId !== saveId) {
        index.activeSaveId = saveId;
        index.generation++;
        index.revision++;
        await this.publish(index);
      }
      return { ok: true, index, document: doc };
    });
  }
  setTrashed(saveId, trashed, {expectedGeneration, expectedRevision} = {}) {
    return this.enqueue(async () => {
      if (typeof trashed !== "boolean") fail("INVALID_TRASH_ACTION");
      const index = await this.readIndex();
      if (index.generation !== expectedGeneration) fail("GENERATION_CONFLICT");
      if (index.activeSaveId === saveId) fail("ACTIVE_SAVE");
      const from = trashed ? index.entries : (index.trashedEntries || []), target = from.find(e => e.saveId === saveId);
      if (!target) fail("SAVE_NOT_FOUND");
      if (target.revision !== expectedRevision) fail("REVISION_CONFLICT");
      const document = await this.readDocument({...index,entries:from},saveId);
      await this.requireAssets(document);
      index.trashedEntries ||= [];
      if (trashed) { index.entries = index.entries.filter(e => e.saveId !== saveId); index.trashedEntries.push({...target,trashedAt:new Date().toISOString()}); }
      else { index.trashedEntries = index.trashedEntries.filter(e => e.saveId !== saveId); const restored={...target};delete restored.trashedAt;index.entries.push(restored); }
      index.revision++;await this.publish(index);
      if (trashed) {
        this.evictSaveAssets(saveId);
        this.verifiedDocuments.delete(saveId);
      } else {
        this.recordSaveAssets(saveId, target.contentHash, document.assetReferences);
      }
      return {ok:true,index};
    });
  }
  getSource(digest) {
    return this.enqueue(
      async () => {
        if (!digestId(digest)) fail("INVALID_DIGEST");
        const index = await this.readIndex();
        if (!Object.hasOwn(index.imports, digest)) return null;
        const bytes = await fs.readFile(
          path.join(this.root, "sources", digest + ".json"),
        );
        if (hash(bytes) !== digest) fail("SOURCE_INTEGRITY_FAILED");
        return { sourceDigest: digest, sourceText: bytes.toString("utf8") };
      },
      { write: false },
    );
  }
  getAsset(id) {
    return this.enqueue(
      async () => {
        if (typeof id !== "string" || !/^asset-[a-f0-9]{64}$/.test(id))
          fail("INVALID_ASSET_ID");
        // Only published documents authorize asset reads; orphan staging is private.
        const index = await this.readIndex();
        this.reconcileAssetCache(index.entries);
        let allowed = (this.assetOwners.get(id)?.size || 0) > 0;
        if (!allowed) {
          for (const e of index.entries) {
            if (this.saveAssetRefs.has(e.saveId)) continue;
            const doc = await this.readDocument(index, e.saveId);
            if (doc.assetReferences.includes(id)) {
              allowed = true;
              break;
            }
          }
        }
        if (!allowed) return null;
        const file = path.join(this.root, "assets", id.slice(6) + ".json");
        let bytes;
        let asset;
        try {
          bytes = await fs.readFile(file);
          asset = JSON.parse(bytes.toString("utf8"));
          if (hash(Buffer.from(asset.dataBase64, "base64")) !== id.slice(6))
            fail("ASSET_INTEGRITY_FAILED");
        } catch (error) {
          this.verifiedAssets.delete(id);
          throw error;
        }
        if (asset.resourceId === id) {
          try {
            const stat = await this.statOptional(file);
            if (stat && stat.size === bytes.length) {
              this.verifiedAssets.set(id, statMeta(stat));
            }
          } catch {
            this.verifiedAssets.delete(id);
          }
        }
        return asset;
      },
      { write: false },
    );
  }
  async readPreferences() {
    const bytes = await this.readOptional(
      path.join(this.root, "preferences.json"),
    );
    const prefs = bytes
      ? JSON.parse(bytes.toString("utf8"))
      : { schemaVersion: 1, revision: 0, values: {} };
    this.schema.safeTree(prefs);
    if (
      prefs.schemaVersion !== 1 ||
      !Number.isSafeInteger(prefs.revision) ||
      prefs.revision < 0 ||
      !prefs.values ||
      typeof prefs.values !== "object" ||
      Array.isArray(prefs.values)
    )
      fail("INVALID_PREFERENCES");
    return prefs;
  }
  loadPreferences() {
    return this.enqueue(
      async () => ({
        ok: true,
        preferences: await this.readPreferences(),
      }),
      { write: false },
    );
  }
  savePreferences(values, { expectedRevision, owned = false } = {}) {
    let snapshot;
    if (owned) {
      if (values === undefined) {
        return Promise.resolve({
          ok: false,
          code: "INVALID_PREFERENCES",
          message: "preferences values required",
        });
      }
      snapshot = values;
    } else {
      try {
        snapshot = clone(values);
      } catch (error) {
        return Promise.resolve({
          ok: false,
          code: "INVALID_PREFERENCES",
          message: error.message,
        });
      }
    }
    return this.enqueue(async () => {
      this.schema.safeTree(snapshot);
      if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot))
        fail("INVALID_PREFERENCES");
      const old = await this.readPreferences();
      if (expectedRevision !== undefined && old.revision !== expectedRevision)
        fail("REVISION_CONFLICT");
      const preferences = {
        schemaVersion: 1,
        revision: old.revision + 1,
        values: snapshot,
      };
      await this.atomicWrite(
        path.join(this.root, "preferences.json"),
        Buffer.from(JSON.stringify(preferences)),
      );
      return { ok: true, preferences };
    });
  }
}
module.exports = { SaveVault };
