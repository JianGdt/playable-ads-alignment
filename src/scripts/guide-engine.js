const SNAP_PX = 2;
const DRAG_THRESHOLD_PX = 3;
const FULL_FRAME_AREA_RATIO = 0.75;

function el(tag, className) {
  const e = document.createElement("div");
  if (className) e.className = className;
  e.dataset.tag = tag;
  return e;
}

function shortLabel(node) {
  if (!node || !node.tagName) return "";
  let s = node.tagName.toLowerCase();
  if (node.id) s += `#${node.id}`;
  else if (node.className && typeof node.className === "string" && node.className.trim()) {
    s += "." + node.className.trim().split(/\s+/).slice(0, 2).join(".");
  }
  return s;
}

function isTextLike(node) {
  return /^(a|button|span|strong|em|b|i|small|p|h1|h2|h3|h4|h5|h6|label|li|text|tspan)$/i.test(node.tagName);
}

function hasOwnText(node) {
  return Array.from(node.childNodes).some((child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim().length > 0);
}

/**
 * Wires up a live alignment/spacing overlay for the content inside `iframeEl`.
 * `overlay` is a DOM node absolutely positioned to exactly match the iframe's box.
 */
export class GuideEngine {
  constructor(iframeEl, overlay, inspector) {
    this.iframe = iframeEl;
    this.overlay = overlay;
    this.inspector = inspector; // callback(info|null)
    this.settings = {
      grid: true,
      gridSize: 8,
      rulers: true,
      centerLines: true,
      spacingAllEdges: false,
    };
    this.pinned = null;
    this.drag = null;
    this._build();
  }

  _build() {
    this.overlay.innerHTML = "";
    this.gridLayer = el("div", "guide-grid-layer");
    this.centerV = el("div", "guide-center guide-center-v");
    this.centerH = el("div", "guide-center guide-center-h");
    this.hoverBox = el("div", "guide-hover-box");
    this.hoverLabel = el("div", "guide-hover-label font-mono");
    this.spacing = {
      top: this._spacingLine(),
      left: this._spacingLine(),
      right: this._spacingLine(),
      bottom: this._spacingLine(),
    };

    this.overlay.append(
      this.gridLayer,
      this.centerV,
      this.centerH,
      this.spacing.top.line,
      this.spacing.left.line,
      this.spacing.right.line,
      this.spacing.bottom.line,
      this.spacing.top.label,
      this.spacing.left.label,
      this.spacing.right.label,
      this.spacing.bottom.label,
      this.hoverBox,
      this.hoverLabel
    );
    this._hideHover();
    this.applySettings(this.settings);
  }

  _spacingLine() {
    return {
      line: el("div", "guide-spacing-line"),
      label: el("div", "guide-spacing-label font-mono"),
    };
  }

  applySettings(next) {
    this.settings = { ...this.settings, ...next };
    const s = this.settings;
    this.gridLayer.style.display = s.grid ? "block" : "none";
    this.gridLayer.style.backgroundSize = `${s.gridSize}px ${s.gridSize}px`;
    this.centerV.style.display = s.centerLines ? "block" : "none";
    this.centerH.style.display = s.centerLines ? "block" : "none";
  }

  attach() {
    const doc = this.iframe.contentDocument;
    const win = this.iframe.contentWindow;
    if (!doc || !win) return;
    this._doc = doc;
    this._win = win;

    this._onMove = (e) => this._handleHover(this._pickEditableTarget(e), false);
    this._onLeave = () => {
      if (!this.pinned) this._hideHover();
    };
    this._onClick = (e) => {
      if (this._suppressNextClick) {
        this._suppressNextClick = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const target = this._pickEditableTarget(e);
      if (!target) return;
      if (this.pinned === target) {
        this.pinned = null;
        this._handleHover(target, false);
      } else {
        this.pinned = target;
        this._handleHover(target, true);
      }
    };
    this._onPointerDown = (e) => this._startDrag(e);
    this._onPointerMove = (e) => this._updateDrag(e);
    this._onPointerUp = (e) => this._endDrag(e);
    this._onDragStart = (e) => e.preventDefault();

    doc.addEventListener("mousemove", this._onMove, true);
    doc.addEventListener("mouseleave", this._onLeave, true);
    doc.addEventListener("click", this._onClick, true);
    doc.addEventListener("dragstart", this._onDragStart, true);
    doc.addEventListener("pointerdown", this._onPointerDown, true);
    doc.addEventListener("pointermove", this._onPointerMove, true);
    doc.addEventListener("pointerup", this._onPointerUp, true);
    doc.addEventListener("pointercancel", this._onPointerUp, true);

    this._resizeObserver = new win.ResizeObserver(() => {
      if (this.pinned) this._handleHover(this.pinned, true);
    });
    this._resizeObserver.observe(doc.documentElement);
  }

  detach() {
    if (!this._doc) return;
    this._doc.removeEventListener("mousemove", this._onMove, true);
    this._doc.removeEventListener("mouseleave", this._onLeave, true);
    this._doc.removeEventListener("click", this._onClick, true);
    this._doc.removeEventListener("dragstart", this._onDragStart, true);
    this._doc.removeEventListener("pointerdown", this._onPointerDown, true);
    this._doc.removeEventListener("pointermove", this._onPointerMove, true);
    this._doc.removeEventListener("pointerup", this._onPointerUp, true);
    this._doc.removeEventListener("pointercancel", this._onPointerUp, true);
    this._resizeObserver?.disconnect();
  }

  getHtml(options = {}) {
    const doc = this.iframe.contentDocument;
    if (!doc?.documentElement) return "";
    const clone = doc.documentElement.cloneNode(true);
    const patches = this._alignmentPatches(doc);

    if (patches.length > 0) {
      const patchScript = doc.createElement("script");
      patchScript.setAttribute("data-align-export", "patches");
      patchScript.textContent = this._exportPatchScript(patches);
      clone.querySelector("body")?.append(patchScript);
    }

    return "<!doctype html>\n" + clone.outerHTML;
  }

  _alignmentPatches(doc) {
    return Array.from(doc.querySelectorAll("[data-align-translate-x], [data-align-translate-y]"))
      .map((node) => ({
        selector: this._selectorPath(node),
        x: Number(node.dataset.alignTranslateX || 0),
        y: Number(node.dataset.alignTranslateY || 0),
        baseTransform: node.dataset.alignOriginalTransform || "",
      }))
      .filter((patch) => patch.selector && (patch.x !== 0 || patch.y !== 0));
  }

  _selectorPath(node) {
    const parts = [];
    let current = node;
    while (current && current.nodeType === Node.ELEMENT_NODE && current !== this._doc.documentElement) {
      const parent = current.parentElement;
      if (!parent) break;
      const tag = current.tagName.toLowerCase();
      const index =
        Array.from(parent.children).filter((child) => child.tagName === current.tagName).indexOf(current) + 1;
      parts.unshift(`${tag}:nth-of-type(${index})`);
      if (current === this._doc.body) break;
      current = parent;
    }
    return parts.join(" > ");
  }

  _exportPatchScript(patches) {
    return `
(function () {
  var patches = ${JSON.stringify(patches)};

  function applyAlignPatches() {
    patches.forEach(function (patch) {
      var node = document.querySelector(patch.selector);
      if (!node) return;

      var x = Number(patch.x || 0);
      var y = Number(patch.y || 0);
      var translate = "translate(" + x + "px, " + y + "px)";
      var base = patch.baseTransform || "";

      node.dataset.alignTranslateX = String(x);
      node.dataset.alignTranslateY = String(y);
      node.dataset.alignOriginalTransform = base;
      node.style.transform = base ? base + " " + translate : translate;
      node.style.willChange = "transform";
    });
  }

  function scheduleAlignPatches() {
    applyAlignPatches();
    requestAnimationFrame(applyAlignPatches);
    setTimeout(applyAlignPatches, 0);
    setTimeout(applyAlignPatches, 250);
    setTimeout(applyAlignPatches, 1000);
    setTimeout(applyAlignPatches, 2500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scheduleAlignPatches, { once: true });
  } else {
    scheduleAlignPatches();
  }
  window.addEventListener("load", scheduleAlignPatches, { once: true });

  if (window.MutationObserver && document.body) {
    var pending = false;
    new MutationObserver(function () {
      if (pending) return;
      pending = true;
      requestAnimationFrame(function () {
        pending = false;
        applyAlignPatches();
      });
    }).observe(document.body, { childList: true, subtree: true });
  }
})();
`;
  }

  _hideHover() {
    this.hoverBox.style.display = "none";
    this.hoverLabel.style.display = "none";
    Object.values(this.spacing).forEach((s) => {
      s.line.style.display = "none";
      s.label.style.display = "none";
    });
    this.inspector?.(null);
  }

  _handleHover(node, isPinned) {
    if (!node || node === this._doc.documentElement || node === this._doc.body) {
      if (!this.pinned) this._hideHover();
      return;
    }
    const rect = node.getBoundingClientRect();
    const vw = this._win.innerWidth;
    const vh = this._win.innerHeight;

    this.hoverBox.style.display = "block";
    this.hoverBox.style.left = `${rect.left}px`;
    this.hoverBox.style.top = `${rect.top}px`;
    this.hoverBox.style.width = `${rect.width}px`;
    this.hoverBox.style.height = `${rect.height}px`;
    this.hoverBox.classList.toggle("guide-hover-box--pinned", isPinned);

    this.hoverLabel.style.display = "block";
    this.hoverLabel.textContent = `${shortLabel(node)}  ${Math.round(rect.width)}×${Math.round(rect.height)}`;
    const labelTop = rect.top > 20 ? rect.top - 20 : rect.bottom + 4;
    this.hoverLabel.style.left = `${Math.max(0, rect.left)}px`;
    this.hoverLabel.style.top = `${labelTop}px`;

    // distances to frame edges
    const dTop = rect.top;
    const dLeft = rect.left;
    const dRight = vw - rect.right;
    const dBottom = vh - rect.bottom;

    const showAll = this.settings.spacingAllEdges || isPinned;
    this._drawSpacing("top", showAll || dTop < 200, rect.left + rect.width / 2, 0, rect.left + rect.width / 2, rect.top, dTop);
    this._drawSpacing("bottom", showAll || dBottom < 200, rect.left + rect.width / 2, rect.bottom, rect.left + rect.width / 2, vh, dBottom);
    this._drawSpacing("left", showAll || dLeft < 200, 0, rect.top + rect.height / 2, rect.left, rect.top + rect.height / 2, dLeft);
    this._drawSpacing("right", showAll || dRight < 200, rect.right, rect.top + rect.height / 2, vw, rect.top + rect.height / 2, dRight);

    // center alignment check
    const elCenterX = rect.left + rect.width / 2;
    const elCenterY = rect.top + rect.height / 2;
    const frameCenterX = vw / 2;
    const frameCenterY = vh / 2;
    const offX = elCenterX - frameCenterX;
    const offY = elCenterY - frameCenterY;
    this.centerV.classList.toggle("guide-center--hit", Math.abs(offX) <= SNAP_PX);
    this.centerH.classList.toggle("guide-center--hit", Math.abs(offY) <= SNAP_PX);

    // grid alignment check
    const g = this.settings.gridSize;
    const offGridLeft = rect.left % g;
    const gridLeftDelta = Math.min(offGridLeft, g - offGridLeft);
    const offGridTop = rect.top % g;
    const gridTopDelta = Math.min(offGridTop, g - offGridTop);

    if (this.inspector) {
      const cs = this._win.getComputedStyle(node);
      this.inspector({
        label: shortLabel(node),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        top: Math.round(rect.top),
        left: Math.round(rect.left),
        right: Math.round(dRight),
        bottom: Math.round(dBottom),
        margin: [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft],
        padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft],
        centeredX: Math.abs(offX) <= SNAP_PX,
        centeredY: Math.abs(offY) <= SNAP_PX,
        offsetX: Math.round(offX),
        offsetY: Math.round(offY),
        gridAlignedLeft: gridLeftDelta <= SNAP_PX,
        gridAlignedTop: gridTopDelta <= SNAP_PX,
        gridDeltaLeft: Math.round(gridLeftDelta),
        gridDeltaTop: Math.round(gridTopDelta),
        pinned: isPinned,
      });
    }
  }

  _startDrag(e) {
    const node = this._pickEditableTarget(e);
    if (e.button !== 0 || !node) return;
    e.preventDefault();
    e.stopPropagation();
    this.drag = {
      node,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      baseX: Number(node.dataset.alignTranslateX || 0),
      baseY: Number(node.dataset.alignTranslateY || 0),
      originalTransform: node.dataset.alignOriginalTransform ?? node.style.transform ?? "",
      moved: false,
    };
    if (!node.dataset.alignOriginalTransform) {
      node.dataset.alignOriginalTransform = node.style.transform || "";
    }
    try {
      node.setPointerCapture?.(e.pointerId);
    } catch {
      // Some non-hit-tested layers, such as pointer-events:none text, cannot capture.
    }
  }

  _updateDrag(e) {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    const dx = e.clientX - this.drag.startX;
    const dy = e.clientY - this.drag.startY;
    if (!this.drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;

    this.drag.moved = true;
    this._suppressNextClick = true;
    e.preventDefault();
    e.stopPropagation();

    const nextX = Math.round(this.drag.baseX + dx);
    const nextY = Math.round(this.drag.baseY + dy);
    this._applyTranslate(this.drag.node, nextX, nextY);
    this.pinned = this.drag.node;
    this._handleHover(this.drag.node, true);
  }

  _endDrag(e) {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    try {
      this.drag.node.releasePointerCapture?.(e.pointerId);
    } catch {
      // Pointer capture may not exist for layers selected by geometry fallback.
    }
    if (this.drag.moved) {
      e.preventDefault();
      e.stopPropagation();
      this.pinned = this.drag.node;
      this._handleHover(this.drag.node, true);
    }
    this.drag = null;
  }

  _isEditableTarget(node) {
    return Boolean(node && node.nodeType === Node.ELEMENT_NODE && node !== this._doc.documentElement && node !== this._doc.body);
  }

  _pickEditableTarget(e) {
    const stack =
      typeof this._doc.elementsFromPoint === "function"
        ? this._doc.elementsFromPoint(e.clientX, e.clientY)
        : [e.target];

    const direct = stack.find((node) => this._isEditableTarget(node) && this._isPreciseEditableLayer(node));
    if (direct) return direct;

    return (
      this._findLayerByGeometry(e.clientX, e.clientY) ||
      stack.find((node) => this._isEditableTarget(node) && !this._isTransparentFrameOverlay(node)) ||
      null
    );
  }

  _isPreciseEditableLayer(node) {
    if (this._isTransparentFrameOverlay(node)) return false;
    if (/^(img|svg|video|canvas|button|a|text|tspan)$/i.test(node.tagName)) return true;
    if (isTextLike(node) || hasOwnText(node)) return true;
    return false;
  }

  _findLayerByGeometry(x, y) {
    const candidates = Array.from(this._doc.body?.querySelectorAll("*") || [])
      .filter((node) => this._isEditableTarget(node) && this._pointInsideNode(node, x, y) && this._isPreciseEditableLayer(node))
      .map((node) => {
        const rect = node.getBoundingClientRect();
        const area = rect.width * rect.height;
        const textScore = isTextLike(node) || hasOwnText(node) ? 0 : 1;
        return { node, area, textScore };
      })
      .sort((a, b) => a.textScore - b.textScore || a.area - b.area);

    return candidates[0]?.node || null;
  }

  _pointInsideNode(node, x, y) {
    return Array.from(node.getClientRects()).some(
      (rect) => rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
    );
  }

  _isTransparentFrameOverlay(node) {
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) return true;

    const frameArea = this._win.innerWidth * this._win.innerHeight;
    const nodeArea = rect.width * rect.height;
    if (nodeArea / frameArea < FULL_FRAME_AREA_RATIO) return false;

    const cs = this._win.getComputedStyle(node);
    const isTransparentBg =
      !cs.backgroundColor ||
      cs.backgroundColor === "transparent" ||
      /rgba?\(\s*0\s*,\s*0\s*,\s*0\s*(?:,\s*0\s*)?\)/i.test(cs.backgroundColor);
    const hasVisibleMedia = /^(img|svg|video|canvas)$/i.test(node.tagName);
    const hasReadableText = isTextLike(node) && (node.textContent || "").trim().length > 0;

    return isTransparentBg && !hasVisibleMedia && !hasReadableText;
  }

  _applyTranslate(node, x, y) {
    node.dataset.alignTranslateX = String(x);
    node.dataset.alignTranslateY = String(y);
    const base = node.dataset.alignOriginalTransform || "";
    const translate = `translate(${x}px, ${y}px)`;
    node.style.transform = base ? `${base} ${translate}` : translate;
    node.style.willChange = "transform";
  }

  _drawSpacing(key, show, x1, y1, x2, y2, distance) {
    const { line, label } = this.spacing[key];
    if (!show || distance <= 0.5) {
      line.style.display = "none";
      label.style.display = "none";
      return;
    }
    line.style.display = "block";
    const len = Math.hypot(x2 - x1, y2 - y1);
    const angle = Math.atan2(y2 - y1, x2 - x1) * (180 / Math.PI);
    line.style.left = `${x1}px`;
    line.style.top = `${y1}px`;
    line.style.width = `${len}px`;
    line.style.transform = `rotate(${angle}deg)`;

    label.style.display = "block";
    label.textContent = `${Math.round(distance)}`;
    label.style.left = `${(x1 + x2) / 2}px`;
    label.style.top = `${(y1 + y2) / 2}px`;
  }
}
