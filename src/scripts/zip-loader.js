import JSZip from "jszip";

const MIME_TYPES = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  eot: "application/vnd.ms-fontobject",
  mp4: "video/mp4",
  webm: "video/webm",
};

function extOf(path) {
  const m = /\.([a-z0-9]+)$/i.exec(path);
  return m ? m[1].toLowerCase() : "";
}

function mimeFor(path) {
  return MIME_TYPES[extOf(path)] || "application/octet-stream";
}

function dirname(path) {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

function packageRoot(path) {
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return "";
  const distIndex = parts.indexOf("dist");
  if (distIndex !== -1) return parts.slice(0, distIndex + 1).join("/");
  return parts.length > 1 ? parts[0] : "";
}

function isSourceAppShell(html) {
  return /<div\s+id=["']root["']\s*>\s*<\/div>/i.test(html) && /<script[^>]+src=["']\/?src\/[^"']+\.(jsx|tsx|js|ts)["']/i.test(html);
}

async function chooseHtmlEntry(htmlEntries) {
  const candidates = await Promise.all(
    htmlEntries.map(async (entry) => {
      const html = await entry.async("text");
      const path = entry.name.replace(/^\/+/, "");
      const lowerPath = path.toLowerCase();
      const sourceShell = isSourceAppShell(html);
      let score = 0;

      if (/(^|\/)dist\//.test(lowerPath)) score += 120;
      if (/(^|\/)(build|public)\//.test(lowerPath)) score += 60;
      if (/(^|\/)index\.html?$/.test(lowerPath)) score += 20;
      if (/<script[^>]+type=["']module["'][^>]*crossorigin/i.test(html)) score += 40;
      if (/<style[\s>]/i.test(html)) score += 20;
      if (html.length > 20000) score += 20;
      if (sourceShell) score -= 200;

      return { entry, html, path, score };
    })
  );

  candidates.sort((a, b) => b.score - a.score || a.path.split("/").length - b.path.split("/").length);
  return candidates[0];
}

/** Resolve a relative reference against a base directory inside the zip. */
function resolveZipPath(baseDir, ref, rootDir = "") {
  if (!ref) return null;
  const clean = ref.trim();
  if (
    /^(https?:)?\/\//i.test(clean) ||
    clean.startsWith("data:") ||
    clean.startsWith("mailto:") ||
    clean.startsWith("tel:") ||
    clean.startsWith("#")
  ) {
    return null; // leave untouched
  }
  if (clean.startsWith("/")) {
    return (rootDir ? rootDir + "/" : "") + clean.replace(/^\/+/, "");
  }
  try {
    const base = "zip://root/" + (baseDir ? baseDir + "/" : "");
    const url = new URL(clean, base);
    let p = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    return p;
  } catch {
    return null;
  }
}

const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;

function rewriteCssText(cssText, baseDir, dataUrlFor, rootDir = "") {
  return cssText.replace(CSS_URL_RE, (whole, quote, ref) => {
    const resolved = resolveZipPath(baseDir, ref, rootDir);
    if (!resolved) return whole;
    const dataUrl = dataUrlFor(resolved);
    if (!dataUrl) return whole;
    return `url("${dataUrl}")`;
  });
}

const URL_ATTR_TAGS = [
  ["img", "src"],
  ["img", "srcset"],
  ["source", "src"],
  ["source", "srcset"],
  ["video", "src"],
  ["video", "poster"],
  ["audio", "src"],
  ["input", "src"],
  ["track", "src"],
];

function rewriteSrcset(value, baseDir, dataUrlFor, rootDir = "") {
  return value
    .split(",")
    .map((part) => {
      const seg = part.trim();
      if (!seg) return seg;
      const [ref, descriptor] = seg.split(/\s+/, 2);
      const resolved = resolveZipPath(baseDir, ref, rootDir);
      const dataUrl = resolved ? dataUrlFor(resolved) : null;
      const finalRef = dataUrl || ref;
      return descriptor ? `${finalRef} ${descriptor}` : finalRef;
    })
    .join(", ");
}

/**
 * Load a zip File, find the HTML entry, and return a fully self-contained
 * HTML string (all local assets inlined as data URLs) plus metadata.
 */
export async function loadZipAsHtml(file) {
  const zip = await JSZip.loadAsync(file);
  const entries = Object.values(zip.files).filter((f) => !f.dir);

  if (entries.length === 0) {
    throw new Error("The zip file is empty.");
  }

  const htmlEntries = entries.filter((f) => /\.html?$/i.test(f.name));
  if (htmlEntries.length === 0) {
    throw new Error("No .html file was found inside the zip.");
  }
  const preferredCandidate = await chooseHtmlEntry(htmlEntries);
  const preferred = preferredCandidate.entry;

  const baseDir = dirname(preferred.name);
  const rootDir = packageRoot(preferred.name);

  // cache of resolved-path -> data URL, built lazily
  const dataUrlCache = new Map();
  const entryByPath = new Map(entries.map((f) => [f.name.replace(/^\/+/, ""), f]));

  function findEntry(path) {
    if (entryByPath.has(path)) return entryByPath.get(path);
    // try case-insensitive fallback
    const lower = path.toLowerCase();
    for (const [key, val] of entryByPath) {
      if (key.toLowerCase() === lower) return val;
    }
    return null;
  }

  function dataUrlFor(path) {
    if (dataUrlCache.has(path)) return dataUrlCache.get(path);
    return null; // resolved during the async pre-pass below
  }

  // Pre-pass: base64-encode every asset up front so rewriting can be synchronous.
  await Promise.all(
    entries.map(async (entry) => {
      const path = entry.name.replace(/^\/+/, "");
      if (/\.html?$/i.test(path)) return; // handled separately
      const b64 = await entry.async("base64");
      dataUrlCache.set(path, `data:${mimeFor(path)};base64,${b64}`);
    })
  );

  const htmlText = preferredCandidate.html;
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlText, "text/html");

  // rewrite element attributes
  for (const [tag, attr] of URL_ATTR_TAGS) {
    doc.querySelectorAll(tag).forEach((el) => {
      const val = el.getAttribute(attr);
      if (!val) return;
      if (attr === "srcset") {
        el.setAttribute(attr, rewriteSrcset(val, baseDir, dataUrlFor, rootDir));
      } else {
        const resolved = resolveZipPath(baseDir, val, rootDir);
        const dataUrl = resolved ? dataUrlFor(resolved) : null;
        if (dataUrl) el.setAttribute(attr, dataUrl);
      }
    });
  }

  // <a href> pointing at local files (rare, but normalize so nothing 404s silently)
  doc.querySelectorAll("a[href]").forEach((el) => {
    const val = el.getAttribute("href");
    const resolved = resolveZipPath(baseDir, val, rootDir);
    if (resolved && findEntry(resolved) && /\.html?$/i.test(resolved)) {
      el.setAttribute("href", "#");
      el.setAttribute("data-original-href", val);
    }
  });

  // inline style="" url() references
  doc.querySelectorAll("[style]").forEach((el) => {
    const style = el.getAttribute("style");
    if (style && CSS_URL_RE.test(style)) {
      el.setAttribute("style", rewriteCssText(style, baseDir, dataUrlFor, rootDir));
    }
  });

  // <style> blocks
  doc.querySelectorAll("style").forEach((el) => {
    el.textContent = rewriteCssText(el.textContent || "", baseDir, dataUrlFor, rootDir);
  });

  // <link rel="stylesheet" href="local.css"> -> inline <style>, rewritten
  const linkEls = Array.from(doc.querySelectorAll('link[rel="stylesheet"]'));
  for (const el of linkEls) {
    const href = el.getAttribute("href");
    const resolved = resolveZipPath(baseDir, href, rootDir);
    if (!resolved) continue;
    const cssEntry = findEntry(resolved);
    if (!cssEntry) continue;
    const cssText = await cssEntry.async("text");
    const cssBaseDir = dirname(resolved);
    const rewritten = rewriteCssText(cssText, cssBaseDir, dataUrlFor, rootDir);
    const styleEl = doc.createElement("style");
    styleEl.setAttribute("data-inlined-from", href || "");
    styleEl.textContent = rewritten;
    el.replaceWith(styleEl);
  }

  // <script src="local.js"> -> inline <script>, left as-is text (best effort)
  const scriptEls = Array.from(doc.querySelectorAll("script[src]"));
  for (const el of scriptEls) {
    const src = el.getAttribute("src");
    const resolved = resolveZipPath(baseDir, src, rootDir);
    if (!resolved) continue;
    const jsEntry = findEntry(resolved);
    if (!jsEntry) continue;
    const jsText = await jsEntry.async("text");
    const scriptEl = doc.createElement("script");
    scriptEl.textContent = jsText;
    el.replaceWith(scriptEl);
  }

  // ensure a sane viewport meta exists for mobile-accurate rendering
  if (!doc.querySelector('meta[name="viewport"]')) {
    const meta = doc.createElement("meta");
    meta.setAttribute("name", "viewport");
    meta.setAttribute("content", "width=device-width, initial-scale=1");
    doc.head?.prepend(meta);
  }

  const finalHtml = "<!doctype html>\n" + doc.documentElement.outerHTML;

  return {
    html: finalHtml,
    entryName: preferred.name,
    fileCount: entries.length,
    zipName: file.name,
  };
}
