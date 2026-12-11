import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

// Copies the pdf.js worker into public/ so the deployed origin serves it
// same-origin (workerSrc = /pdfjs/pdf.worker.min.mjs). Runs from the prebuild
// step, after the platform's copy-pdf-assets.mjs has copied the cmaps,
// standard fonts and wasm resources into public/pdfjs/.
const root = process.cwd();
const src = join(root, "node_modules", "pdfjs-dist", "build", "pdf.worker.min.mjs");
const targetDir = join(root, "public", "pdfjs");
mkdirSync(targetDir, { recursive: true });
copyFileSync(src, join(targetDir, "pdf.worker.min.mjs"));
console.log("copy-pdf-worker: public/pdfjs/pdf.worker.min.mjs written");
