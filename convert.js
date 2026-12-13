"use strict";

// Convert tab: one tab, two directions (images.js and pdfimages.js).
// Dropped files pick their direction: PDFs are turned into images, pictures into a PDF.
(() => {

const isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

// Old links to the separate tabs open the matching direction
const ALIASES = { images: "images", "pdf-to-images": "pdf" };
let dir = ALIASES[location.hash.slice(1)] || localStorage.getItem("convertDir");
if (!convertModes[dir]) dir = "images";
if (ALIASES[location.hash.slice(1)]) history.replaceState(null, "", "#convert");

function setDir(d) {
  dir = d;
  localStorage.setItem("convertDir", d);
  document.querySelectorAll("[data-dir-panel]").forEach((p) => (p.hidden = p.dataset.dirPanel !== d));
  document.querySelectorAll("#convert-dir [data-dir]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.dir === d));
}

function handle(list) {
  const all = [...list];
  if (!all.length) return;
  const d = all.every(isPdf) ? "pdf" : "images";
  setDir(d);
  convertModes[d].handle(all);
}

$("#convert-dir").addEventListener("click", (e) => {
  const b = e.target.closest("[data-dir]");
  if (b) setDir(b.dataset.dir);
});

registerTool("convert", { zone: () => convertModes[dir].zone, handle });
setDir(dir);

})();
