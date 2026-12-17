// Copies the PDF.js support files (character maps, standard fonts, image decoders, colour profiles)
// into public/pdfjs so PDFs with Korean text, non-embedded fonts or JPEG 2000 images render offline.
import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = dirname(require.resolve("pdfjs-dist/package.json"));
const out = join(import.meta.dirname, "..", "public", "pdfjs");
mkdirSync(out, { recursive: true });
for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) cpSync(join(root, dir), join(out, dir), { recursive: true });
console.log("pdfjs assets ->", out);
