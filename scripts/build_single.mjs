import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(root, "dist");
const outDir = path.join(root, "dist-single");

const html = await readFile(path.join(distDir, "index.html"), "utf8");

const scriptMatch = html.match(
  /<script\s+type="module"[^>]*\ssrc="([^"]+)"[^>]*><\/script>/,
);
const styleMatch = html.match(
  /<link\s+rel="stylesheet"[^>]*\shref="([^"]+)"[^>]*>/,
);

if (!scriptMatch || !styleMatch) {
  throw new Error("Could not locate built script or stylesheet tags in dist/index.html");
}

const resolveAsset = (url) => path.join(distDir, url.replace(/^\/+/, ""));

let css = await readFile(resolveAsset(styleMatch[1]), "utf8");
let js = await readFile(resolveAsset(scriptMatch[1]), "utf8");

if (css.includes("</style")) {
  css = css.replace(/<\/style/gi, "<\\/style");
}
if (js.includes("</script")) {
  js = js.replace(/<\/script/gi, "<\\/script");
}

// 原构建脚本位于 head 且为 module（延迟执行）；内联后改为经典脚本并移到 body 末尾，
// 保证 DOM 已就绪，同时避免 file:// 下模块脚本的跨域限制。
const inlined = html
  .replace(styleMatch[0], () => `<style>\n${css}\n</style>`)
  .replace(scriptMatch[0], "")
  .replace("</body>", () => `<script>\n"use strict";\n${js}\n</script>\n  </body>`);

await mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, "index.html");
await writeFile(outFile, inlined, "utf8");

const bytes = Buffer.byteLength(inlined, "utf8");
console.log(`Built ${outFile} (${bytes} bytes)`);
