"use strict";

// PDF to images (one direction of the Convert tab): draws the pages of a PDF as PNG or JPG pictures
(() => {

const DPI = { low: 72, medium: 150, high: 300 };
// Keep each picture within what every browser's canvas can hold (Safari caps at ~16.7M pixels)
const MAX_PIXELS = 16e6, MAX_SIDE = 16000;
const THUMB_W = 88, THUMB_H = 120; // thumbnail box, CSS px
const MIME = { png: "image/png", jpg: "image/jpeg" };
const ICON_CHECK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>`;

const opts = { format: "png", dpi: "medium" };
try { Object.assign(opts, JSON.parse(localStorage.getItem("pdfImgOpts"))); } catch { /* keep defaults */ }

let pdf = null;       // { name, pages: [{ n, w, h, on }] | null, error } for the chosen file
let doc = null;       // its pdf.js document
let loadToken = 0;    // ignores a load that finishes after another file was chosen
let converting = false;

const drop = $("#pdrop"), panel = $("#pdfimg-panel"), body = $("#pdfimg-body"), grid = $("#pdfimg-pages");
const btn = $("#pdfimg-btn"), stateEl = $("#pdfimg-state"), nameInput = $("#pdfimg-out-name");

const output = outputCard({ name: nameInput, button: btn, status: $("#pdfimg-status"), fallback: "pages" });

const selected = () => pdf?.pages?.filter((p) => p.on) || [];

function render() {
  panel.hidden = !pdf;
  drop.classList.toggle("compact", !!pdf);
  drop.querySelector(".title").textContent = pdf ? "Choose a different PDF" : "Drop a PDF here or click to choose";
  if (!pdf) return;

  const ready = !!pdf.pages;
  body.hidden = !ready;
  stateEl.hidden = ready;
  stateEl.className = `card status${pdf.error ? " error" : ""}`;
  stateEl.innerHTML = pdf.error ? escapeHtml(pdf.error) : `<span class="spinner"></span>Reading PDF…`;

  const sel = selected().length;
  $("#pdfimg-summary").textContent = ready
    ? `${plural(pdf.pages.length, "page")}${sel < pdf.pages.length ? ` · ${sel} selected` : ""}`
    : pdf.name;

  document.querySelectorAll("#pdfimg-opts [data-opt]").forEach((group) => {
    group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.value === opts[group.dataset.opt]));
  });

  // One page downloads as a single picture, several as a ZIP
  $("#pdfimg-ext").textContent = sel === 1 ? `.${opts.format}` : ".zip";
  btn.disabled = converting || !ready || sel === 0;
  btn.textContent = converting ? "Converting…" : `Convert ${sel > 1 ? sel + " pages" : "page"} to ${opts.format.toUpperCase()}`;
  if (!converting && !output.hasResult()) output.set(ready && sel === 0 ? "Select at least one page." : "");
}

/* ---------- Page thumbnails ---------- */

// Drawn as they scroll into view, so long PDFs open quickly
const thumbs = new IntersectionObserver((entries) => {
  entries.filter((e) => e.isIntersecting).forEach((e) => { thumbs.unobserve(e.target); drawThumb(e.target); });
}, { root: grid, rootMargin: "200px" });

async function drawThumb(el) {
  const d = doc, p = pdf.pages[+el.dataset.n - 1];
  try {
    const page = await d.getPage(p.n);
    const vp = page.getViewport({ scale: (p.tw * devicePixelRatio) / p.w });
    const canvas = el.querySelector("canvas");
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
  } catch { /* leave the blank page; converting reports real errors */ }
}

function buildGrid() {
  grid.innerHTML = pdf.pages.map((p) => {
    const s = Math.min(THUMB_W / p.w, THUMB_H / p.h);
    p.tw = Math.round(p.w * s);
    return `<button type="button" class="page" data-n="${p.n}" aria-pressed="${p.on}" aria-label="Page ${p.n}">
      <span class="page-frame"><span class="page-img" style="width:${p.tw}px;height:${Math.round(p.h * s)}px"><canvas></canvas></span></span>
      <span class="page-n">${p.n}</span>
      <span class="check">${ICON_CHECK}</span>
    </button>`;
  }).join("");
  grid.querySelectorAll(".page").forEach((el) => thumbs.observe(el));
}

function syncGrid() {
  grid.querySelectorAll(".page").forEach((el) => el.setAttribute("aria-pressed", pdf.pages[+el.dataset.n - 1].on));
}

/* ---------- Loading ---------- */

function reset() {
  loadToken++;
  thumbs.disconnect();
  grid.innerHTML = "";
  doc?.destroy();
  doc = pdf = null;
  output.clear();
}

async function load(file) {
  reset();
  const token = loadToken;
  pdf = { name: file.name, pages: null, error: null };
  nameInput.value = file.name.replace(/\.pdf$/i, "");
  render();
  let d = null;
  try {
    const pdfjsLib = await loadPdfJs();
    d = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const pages = [];
    for (let n = 1; n <= d.numPages && token === loadToken; n++) {
      // Viewport at scale 1 is in points and accounts for page rotation
      const vp = (await d.getPage(n)).getViewport({ scale: 1 });
      pages.push({ n, w: vp.width, h: vp.height, on: true });
    }
    if (token !== loadToken) return d.destroy();
    doc = d;
    pdf.pages = pages;
    render();
    buildGrid();
  } catch (e) {
    d?.destroy();
    if (token !== loadToken) return;
    pdf.error =
      e?.name === "PasswordException" ? "This PDF is password-protected, so it can't be converted."
      : e?.name === "LoadError" ? "Couldn't load the PDF reader. Check your internet connection and try again."
      : "This file couldn't be opened. Is it a valid PDF?";
    render();
  }
}

function handle(list) {
  if (converting || !list.length) return;
  const file = [...list].find((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
  if (file) return load(file);
  reset();
  pdf = { name: list[0].name, pages: null, error: "That's not a PDF file. Please choose a .pdf file." };
  render();
}

/* ---------- Converting ---------- */

async function renderPage(n, dpi, format) {
  const page = await doc.getPage(n);
  let vp = page.getViewport({ scale: dpi / 72 });
  const fit = Math.min(1, Math.sqrt(MAX_PIXELS / (vp.width * vp.height)), MAX_SIDE / Math.max(vp.width, vp.height));
  if (fit < 1) vp = page.getViewport({ scale: (dpi / 72) * fit });

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; // paper is white, also where JPG can't be transparent
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  const blob = await new Promise((r) => canvas.toBlob(r, MIME[format], 0.92));
  canvas.width = canvas.height = 0; // free the memory now, not at garbage collection
  page.cleanup();
  if (!blob) throw new Error("Couldn't encode image");
  return new Uint8Array(await blob.arrayBuffer());
}

async function convert() {
  const pages = selected();
  const { format, dpi } = opts;
  let failed = false;
  converting = true;
  output.clear();
  render();
  try {
    const digits = String(pdf.pages.length).length;
    const base = output.baseName();
    const files = [];
    for (const [i, p] of pages.entries()) {
      output.set(`<span class="spinner"></span>Converting page ${i + 1} of ${pages.length}…`);
      files.push({ name: `${base}-${String(p.n).padStart(digits, "0")}.${format}`, bytes: await renderPage(p.n, DPI[dpi], format) });
    }
    if (files.length === 1) {
      output.done(files[0].bytes, 1, { ext: format, type: MIME[format], unit: "image" });
    } else {
      output.set(`<span class="spinner"></span>Zipping…`);
      await new Promise((r) => setTimeout(r)); // let the status repaint
      output.done(zip(files), files.length, { ext: "zip", unit: "image" });
    }
  } catch {
    failed = true;
  }
  converting = false;
  render();
  if (failed) output.set("Something went wrong while converting. Try a lower resolution, or the PDF may be damaged.", "error");
}

/* ---------- ZIP (stored, no compression: PNG and JPG are already compressed) ---------- */

const CRC_TABLE = new Uint32Array(256).map((_, i) => {
  let n = i;
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files) {
  const enc = new TextEncoder(), now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [], central = [];
  let offset = 0;

  for (const { name, bytes } of files) {
    const nm = enc.encode(name), crc = crc32(bytes), size = bytes.length;
    // Fields shared by the local header (from byte 4) and the central directory entry (from byte 6)
    const common = (v, at) => {
      v.setUint16(at, 20, true);         // version needed
      v.setUint16(at + 2, 0x0800, true); // flags: UTF-8 names
      v.setUint16(at + 4, 0, true);      // method: stored
      v.setUint16(at + 6, time, true);
      v.setUint16(at + 8, date, true);
      v.setUint32(at + 10, crc, true);
      v.setUint32(at + 14, size, true);  // compressed size
      v.setUint32(at + 18, size, true);  // uncompressed size
      v.setUint16(at + 22, nm.length, true);
    };
    const local = new Uint8Array(30 + nm.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    common(lv, 4);
    local.set(nm, 30);

    const entry = new Uint8Array(46 + nm.length), cv = new DataView(entry.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // version made by
    common(cv, 6);
    cv.setUint32(42, offset, true);
    entry.set(nm, 46);

    parts.push(local, bytes);
    central.push(entry);
    offset += local.length + size;
  }

  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, central.reduce((n, c) => n + c.length, 0), true);
  ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}

/* ---------- Events ---------- */

grid.addEventListener("click", (e) => {
  const el = e.target.closest(".page");
  if (!el || converting) return;
  const p = pdf.pages[+el.dataset.n - 1];
  p.on = !p.on;
  el.setAttribute("aria-pressed", p.on);
  output.clear();
  render();
});

const selectAll = (on) => () => {
  if (converting || !pdf?.pages) return;
  pdf.pages.forEach((p) => (p.on = on));
  syncGrid();
  output.clear();
  render();
};
$("#pdfimg-all").addEventListener("click", selectAll(true));
$("#pdfimg-none").addEventListener("click", selectAll(false));
$("#pdfimg-clear").addEventListener("click", () => { if (!converting) { reset(); render(); } });

$("#pdfimg-opts").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-value]");
  if (!b || converting) return;
  opts[b.closest("[data-opt]").dataset.opt] = b.dataset.value;
  localStorage.setItem("pdfImgOpts", JSON.stringify(opts));
  output.clear();
  render();
});

wireInput(drop, $("#pfile"), handle);
convertModes.pdf = { zone: drop, handle };
btn.addEventListener("click", convert);
render();

})();
