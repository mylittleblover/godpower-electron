"use strict";
const { readFileSync } = require("node:fs");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const makeCsp = (allowInlineScript) =>
  [
    "default-src 'none'",
    `script-src 'self'${allowInlineScript ? " 'unsafe-inline'" : ""}`,
    "style-src 'self' 'unsafe-inline' data:",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
  ].join("; ");
const MAIN_CSP = makeCsp(true);
const RENDERER_CSP = makeCsp(false);
function readBuildInfo(root) {
  const info = JSON.parse(
    readFileSync(path.join(root, "resources/BUILD_INFO.json"), "utf8"),
  );
  if (!/^[0-9a-f]{40}$/.test(info.sourceCommit))
    throw Error("Bundled classroom HTML integrity check failed");
  return info;
}
function verifySharedAssetWithInfo(root, name, info) {
  const sha = info.sharedAssets?.[name];
  if (
    name !== "save-schema.js" ||
    typeof sha !== "string" ||
    !/^[0-9a-f]{64}$/.test(sha)
  )
    throw Error("Bundled shared schema integrity check failed");
  const bytes = readFileSync(path.join(root, "resources", name));
  if (createHash("sha256").update(bytes).digest("hex") !== sha)
    throw Error("Bundled shared schema integrity check failed");
  return { info, source: bytes.toString("utf8") };
}
function verifySharedAsset(root, name, expectedInfo = null) {
  const info = readBuildInfo(root);
  if (
    expectedInfo &&
    (expectedInfo.htmlSha256 !== info.htmlSha256 ||
      expectedInfo.htmlBytes !== info.htmlBytes ||
      expectedInfo.sourceCommit !== info.sourceCommit)
  )
    throw Error("Bundled classroom HTML integrity check failed");
  return verifySharedAssetWithInfo(root, name, info);
}
function verifyHtmlWithBuffer(root) {
  const html = readFileSync(path.join(root, "resources/index.html"));
  const info = readBuildInfo(root);
  if (
    info.htmlSha256 !== createHash("sha256").update(html).digest("hex") ||
    info.htmlBytes !== html.length
  )
    throw Error("Bundled classroom HTML integrity check failed");
  for (const name of Object.keys(info.sharedAssets || {}))
    verifySharedAssetWithInfo(root, name, info);
  return { info, html };
}
function verifyHtml(root) {
  return verifyHtmlWithBuffer(root).info;
}
function installProtocol(protocol, root, options = {}) {
  let initialHtml = Buffer.isBuffer(options?.initialHtml)
    ? options.initialHtml
    : null;
  const rendererCache = new Map();
  const readCachedRendererAsset = (relPath) => {
    let cached = rendererCache.get(relPath);
    if (!cached) {
      cached = readFile(path.join(root, relPath)).then(
        (buf) => {
          rendererCache.set(relPath, buf);
          return buf;
        },
        (error) => {
          rendererCache.delete(relPath);
          throw error;
        },
      );
      rendererCache.set(relPath, cached);
    }
    return cached;
  };
  const files = {
    "classroom://app/index.html": [
      "resources/index.html",
      "text/html; charset=utf-8",
      true,
    ],
    "classroom://picker/index.html": [
      "renderer/picker.html",
      "text/html; charset=utf-8",
    ],
    "classroom://picker/animal-fonts.css": [
      "renderer/animal-fonts.css",
      "text/css; charset=utf-8",
    ],
    "classroom://picker/picker.js": [
      "renderer/picker.js",
      "text/javascript; charset=utf-8",
    ],
    "classroom://picker/picker.css": [
      "renderer/picker.css",
      "text/css; charset=utf-8",
    ],
    "classroom://effect/index.html": [
      "renderer/effect.html",
      "text/html; charset=utf-8",
    ],
    "classroom://effect/animal-fonts.css": [
      "renderer/animal-fonts.css",
      "text/css; charset=utf-8",
    ],
    "classroom://effect/hand-cards.js": [
      "renderer/hand-cards.js",
      "text/javascript;charset=utf-8",
    ],
    "classroom://effect/hand-cards.css": [
      "renderer/hand-cards.css",
      "text/css;charset=utf-8",
    ],
    "classroom://effect/effect.js": [
      "renderer/effect.js",
      "text/javascript; charset=utf-8",
    ],
    "classroom://effect/effect.css": [
      "renderer/effect.css",
      "text/css; charset=utf-8",
    ],
  };
  for (const role of ["picker"])
    for (const [name, mime] of [
      ["tooltips.js", "text/javascript"],
      ["tooltips.css", "text/css"],
    ])
      files[`classroom://${role}/${name}`] = [
        `renderer/${name}`,
        mime + "; charset=utf-8",
      ];
  protocol.handle("classroom", async (request) => {
    const entry = files[request.url];
    if (request.method !== "GET" || !entry)
      return new Response("Not found", { status: 404 });
    const isMain = !!entry[2];
    let body;
    if (isMain) {
      if (initialHtml) {
        body = initialHtml;
        initialHtml = null;
      } else {
        body = await readFile(path.join(root, entry[0]));
      }
    } else {
      const cached = rendererCache.get(entry[0]);
      body = Buffer.isBuffer(cached)
        ? cached
        : await readCachedRendererAsset(entry[0]);
    }
    const headers = {
      "Content-Type": entry[1],
      "Content-Security-Policy": isMain ? MAIN_CSP : RENDERER_CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    };
    if (!isMain)
      headers["Cache-Control"] = "public, max-age=31536000, immutable";
    return new Response(body, { headers });
  });
}
module.exports = {
  verifyHtml,
  verifyHtmlWithBuffer,
  verifySharedAsset,
  installProtocol,
};
