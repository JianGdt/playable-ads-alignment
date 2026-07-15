import { loadZipAsHtml } from "./zip-loader.js";
import { GuideEngine } from "./guide-engine.js";

const DEVICES = {
  phone: { label: "Phone", width: 375, height: 667 },
  proMax: { label: "iPhone Pro Max", width: 430, height: 932 },
  ipad: { label: "iPad", width: 768, height: 1024 },
};

const state = {
  device: "phone",
  orientation: "portrait",
  zoom: 1,
  html: null,
  meta: null,
  engine: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const stage = $("#stage");
const frameShell = $("#frame-shell");
const iframe = $("#preview-frame");
const overlay = $("#guide-overlay");
const emptyState = $("#empty-state");
const rulerTop = $("#ruler-top");
const rulerLeft = $("#ruler-left");
const zoomLabel = $("#zoom-label");
const dropZone = $("#drop-zone");
const fileInput = $("#file-input");
const fileMeta = $("#file-meta");
const exportBtn = $("#export-btn");
const inspectorEmpty = $("#inspector-empty");
const inspectorBody = $("#inspector-body");
const toastEl = $("#toast");

function showToast(msg, isError = false) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  toastEl.classList.toggle("border-danger", isError);
  toastEl.classList.toggle("border-line", !isError);
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toastEl.classList.add("hidden"), 3400);
}

function currentDims() {
  const d = DEVICES[state.device];
  return state.orientation === "portrait"
    ? { w: d.width, h: d.height }
    : { w: d.height, h: d.width };
}

function fitZoom() {
  const { w, h } = currentDims();
  const pad = 64;
  const availW = stage.clientWidth - pad;
  const availH = stage.clientHeight - pad;
  const z = Math.min(1, availW / w, availH / h);
  return Math.max(0.25, Math.round(z * 100) / 100);
}

function layout() {
  const { w, h } = currentDims();
  frameShell.style.width = `${w}px`;
  frameShell.style.height = `${h}px`;
  frameShell.style.transform = `scale(${state.zoom})`;
  zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
  drawRulers(w, h);
}

function drawRulers(w, h) {
  drawRuler(rulerTop, w, "h");
  drawRuler(rulerLeft, h, "v");
}

function drawRuler(canvas, length, axis) {
  const zoom = state.zoom;
  const px = axis === "h" ? length : length;
  const size = axis === "h" ? { w: length, h: 20 } : { w: 20, h: length };
  const dpr = window.devicePixelRatio || 1;
  canvas.width = size.w * zoom * dpr;
  canvas.height = size.h * dpr;
  canvas.style.width = `${size.w * zoom}px`;
  canvas.style.height = `${size.h}px`;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size.w * zoom, size.h);
  ctx.fillStyle = "#171b25";
  ctx.fillRect(0, 0, size.w * zoom, size.h);
  ctx.strokeStyle = "#3a4155";
  ctx.fillStyle = "#8992a6";
  ctx.font = "9px IBM Plex Mono, monospace";
  ctx.lineWidth = 1;

  const step = zoom < 0.5 ? 50 : zoom < 0.85 ? 25 : 10;
  for (let p = 0; p <= px; p += step) {
    const major = p % (step * 5) === 0;
    const at = p * zoom + 0.5;
    ctx.beginPath();
    if (axis === "h") {
      ctx.moveTo(at, size.h);
      ctx.lineTo(at, size.h - (major ? 10 : 5));
      ctx.stroke();
      if (major) ctx.fillText(String(p), at + 2, 9);
    } else {
      ctx.moveTo(size.w, at);
      ctx.lineTo(size.w - (major ? 10 : 5), at);
      ctx.stroke();
      if (major) {
        ctx.save();
        ctx.translate(9, at + 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(String(p), 0, 0);
        ctx.restore();
      }
    }
  }
}

function setDevice(key) {
  state.device = key;
  $$(".device-btn").forEach((b) => b.classList.toggle("is-active", b.dataset.device === key));
  state.zoom = fitZoom();
  layout();
}

function setOrientation(o) {
  state.orientation = o;
  $$(".orientation-btn").forEach((b) => b.classList.toggle("is-active", b.dataset.orientation === o));
  state.zoom = fitZoom();
  layout();
}

function setGuideSetting(key, value) {
  state.engine?.applySettings({ [key]: value });
}

function renderInspector(info) {
  if (!info) {
    inspectorEmpty.classList.remove("hidden");
    inspectorBody.classList.add("hidden");
    return;
  }
  inspectorEmpty.classList.add("hidden");
  inspectorBody.classList.remove("hidden");
  inspectorBody.innerHTML = `
    <div class="flex items-center justify-between">
      <span class="font-mono text-xs text-accent truncate">${escapeHtml(info.label)}</span>
      ${info.pinned ? '<span class="text-[10px] uppercase tracking-wide text-warn border border-warn/40 rounded px-1.5 py-0.5">pinned</span>' : ""}
    </div>
    <div class="grid grid-cols-2 gap-2 font-mono text-xs text-text-dim">
      <div class="rounded border border-line bg-panel-2 px-2 py-1.5">W <span class="text-text">${info.width}px</span></div>
      <div class="rounded border border-line bg-panel-2 px-2 py-1.5">H <span class="text-text">${info.height}px</span></div>
      <div class="rounded border border-line bg-panel-2 px-2 py-1.5">Top <span class="text-text">${info.top}px</span></div>
      <div class="rounded border border-line bg-panel-2 px-2 py-1.5">Left <span class="text-text">${info.left}px</span></div>
      <div class="rounded border border-line bg-panel-2 px-2 py-1.5">Right <span class="text-text">${info.right}px</span></div>
      <div class="rounded border border-line bg-panel-2 px-2 py-1.5">Bottom <span class="text-text">${info.bottom}px</span></div>
    </div>
    <div class="space-y-1">
      <div class="text-[10px] uppercase tracking-wide text-text-faint">Center alignment</div>
      <div class="flex gap-2 font-mono text-xs">
        <span class="flex-1 rounded px-2 py-1.5 border ${info.centeredX ? "border-good/50 text-good bg-good/10" : "border-line bg-panel-2 text-text-dim"}">
          H ${info.centeredX ? "centered" : (info.offsetX > 0 ? "+" : "") + info.offsetX + "px"}
        </span>
        <span class="flex-1 rounded px-2 py-1.5 border ${info.centeredY ? "border-good/50 text-good bg-good/10" : "border-line bg-panel-2 text-text-dim"}">
          V ${info.centeredY ? "centered" : (info.offsetY > 0 ? "+" : "") + info.offsetY + "px"}
        </span>
      </div>
    </div>
    <div class="space-y-1">
      <div class="text-[10px] uppercase tracking-wide text-text-faint">Grid snap</div>
      <div class="flex gap-2 font-mono text-xs">
        <span class="flex-1 rounded px-2 py-1.5 border ${info.gridAlignedLeft ? "border-good/50 text-good bg-good/10" : "border-danger/40 text-danger bg-danger/10"}">
          L ${info.gridAlignedLeft ? "on grid" : info.gridDeltaLeft + "px off"}
        </span>
        <span class="flex-1 rounded px-2 py-1.5 border ${info.gridAlignedTop ? "border-good/50 text-good bg-good/10" : "border-danger/40 text-danger bg-danger/10"}">
          T ${info.gridAlignedTop ? "on grid" : info.gridDeltaTop + "px off"}
        </span>
      </div>
    </div>
    <div class="space-y-1">
      <div class="text-[10px] uppercase tracking-wide text-text-faint">Margin (T R B L)</div>
      <div class="font-mono text-xs text-text-dim">${info.margin.join(" · ")}</div>
    </div>
    <div class="space-y-1">
      <div class="text-[10px] uppercase tracking-wide text-text-faint">Padding (T R B L)</div>
      <div class="font-mono text-xs text-text-dim">${info.padding.join(" · ")}</div>
    </div>
  `;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function loadHtmlAsPreview(file) {
  const html = await file.text();
  if (!/<html[\s>]|<!doctype html|<body[\s>]/i.test(html)) {
    throw new Error("That .html file does not look like a complete HTML document.");
  }
  return {
    html,
    entryName: file.name,
    fileCount: 1,
    sourceName: file.name,
    sourceType: "html",
  };
}

async function loadFile(file) {
  if (!file || !/\.(zip|html?)$/i.test(file.name)) {
    showToast("Please drop a .zip or .html file.", true);
    return;
  }
  try {
    const isZip = /\.zip$/i.test(file.name);
    fileMeta.textContent = isZip ? "Unpacking..." : "Reading HTML...";
    const result = isZip ? await loadZipAsHtml(file) : await loadHtmlAsPreview(file);
    state.html = result.html;
    state.meta = result;
    fileMeta.textContent =
      result.sourceType === "html"
        ? `${result.sourceName} · HTML file`
        : `${result.zipName} - ${result.entryName} · ${result.fileCount} files`;
    exportBtn.disabled = false;
    emptyState.classList.add("hidden");
    frameShell.classList.remove("invisible");
    renderIframe();
    showToast("File loaded. Hover or drag elements to adjust spacing.");
  } catch (err) {
    console.error(err);
    fileMeta.textContent = "";
    showToast(err.message || "Couldn't read that file.", true);
  }
}

function renderIframe() {
  if (!state.html) return;
  state.engine?.detach();
  iframe.addEventListener(
    "load",
    () => {
      const engine = new GuideEngine(iframe, overlay, renderInspector);
      engine.attach();
      engine.applySettings(currentGuideSettings());
      state.engine = engine;
    },
    { once: true }
  );
  iframe.srcdoc = state.html;
}

function currentGuideSettings() {
  return {
    grid: $("#toggle-grid").checked,
    gridSize: Number($("#grid-size").value),
    centerLines: $("#toggle-center").checked,
    spacingAllEdges: $("#toggle-spacing").checked,
  };
}

function exportHtml() {
  if (!state.html) return;
  const { w, h } = currentDims();
  const html = state.engine?.getHtml({ width: w, height: h }) || state.html;
  const blob = new Blob([html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const sourceName = state.meta?.sourceName || state.meta?.zipName || "export";
  const base = sourceName.replace(/\.(zip|html?)$/i, "");
  a.download = `${base}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast("Exported a self-contained HTML file.");
}

function wireUI() {
  $$(".device-btn").forEach((b) => b.addEventListener("click", () => setDevice(b.dataset.device)));
  $$(".orientation-btn").forEach((b) => b.addEventListener("click", () => setOrientation(b.dataset.orientation)));

  $("#zoom-out").addEventListener("click", () => {
    state.zoom = Math.max(0.25, Math.round((state.zoom - 0.1) * 100) / 100);
    layout();
  });
  $("#zoom-in").addEventListener("click", () => {
    state.zoom = Math.min(2, Math.round((state.zoom + 0.1) * 100) / 100);
    layout();
  });
  $("#zoom-fit").addEventListener("click", () => {
    state.zoom = fitZoom();
    layout();
  });

  $("#toggle-grid").addEventListener("change", (e) => setGuideSetting("grid", e.target.checked));
  $("#grid-size").addEventListener("change", (e) => setGuideSetting("gridSize", Number(e.target.value)));
  $("#toggle-center").addEventListener("change", (e) => setGuideSetting("centerLines", e.target.checked));
  $("#toggle-spacing").addEventListener("change", (e) => setGuideSetting("spacingAllEdges", e.target.checked));

  fileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) loadFile(file);
    fileInput.value = "";
  });
  dropZone.addEventListener("click", () => fileInput.click());

  ["dragenter", "dragover"].forEach((evt) =>
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.add("border-accent", "bg-accent/5");
    })
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.remove("border-accent", "bg-accent/5");
    })
  );
  dropZone.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) loadFile(file);
  });

  // also allow dropping anywhere on the stage
  ["dragenter", "dragover"].forEach((evt) => stage.addEventListener(evt, (e) => e.preventDefault()));
  stage.addEventListener("drop", (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file) loadFile(file);
  });

  exportBtn.addEventListener("click", exportHtml);

  window.addEventListener("resize", () => {
    state.zoom = fitZoom();
    layout();
  });
}

wireUI();
setDevice("phone");
setOrientation("portrait");
state.zoom = fitZoom();
layout();
