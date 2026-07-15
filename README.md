# Align — ZIP preview & alignment QA

A small Astro + Tailwind tool for checking a marketing/email template's
alignment and spacing on real device sizes before handing it to a tester
(Litmus, Email on Acid, etc).

## What it does

- **Import** a `.zip` export of your template (drag-and-drop or click to browse).
  It finds the `index.html` inside, inlines every local image/CSS/JS as a
  data URL, and renders it in an iframe — no server or asset paths to worry about.
- **Preview** on Phone / iPhone Pro Max / iPad, Portrait or Landscape, with
  zoom controls and pixel rulers along the top and left edges.
- **Guides while you inspect:**
  - Grid overlay (4 / 8 / 10 / 20px)
  - Center alignment lines that turn green when an element is truly centered
  - Hover any element to see its size and live spacing (dashed amber lines
    with px labels) to the frame edges
  - Click an element to **pin** it — the right-hand Inspector panel shows its
    full box model (margin/padding), offsets, and whether it's on-grid /
    centered
- **Export HTML** — downloads a single self-contained `.html` file (images
  inlined) that you can hand straight to a testing tool.

## Getting started

```bash
npm install
npm run dev
```

Then open the printed local URL. To build a static production bundle:

```bash
npm run build
npm run preview
```

## Project structure

```
src/
  layouts/Layout.astro       page shell + fonts
  pages/index.astro          the tool's UI
  scripts/zip-loader.js      unzips + inlines a template into one HTML string
  scripts/guide-engine.js    the hover/pin alignment & spacing overlay
  scripts/app.js             wires up the toolbar, device frame, rulers, export
  styles/global.css          Tailwind v4 theme tokens + guide overlay CSS
```

## Notes

- Everything runs client-side — no upload leaves the browser.
- The guide engine reads live `getBoundingClientRect()` / computed style
  values from the previewed document, so measurements match exactly what a
  browser (and your tester) will see.
- If your template's HTML isn't at the zip's root, the tool still finds it —
  it picks `index.html` if present, otherwise the shallowest `.html` file —
  and resolves all relative asset paths from that file's folder.
