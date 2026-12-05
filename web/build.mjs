// build.mjs - 将 web/public、vendor 依赖（含 esbuild 打包的 mobi-parser）与根目录 open-fonts 组装到 web/dist
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, 'public');
const distDir = path.join(__dirname, 'dist');
const fontsSrcDir = path.resolve(__dirname, '..', 'open-fonts');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

// 1. 复制 public/*
fs.cpSync(publicDir, distDir, { recursive: true });

// 2. 复制/打包 vendor 依赖（jszip.min.js + harfbuzz-subset.wasm + mobi-parser.mjs）
const vendorDir = path.join(distDir, 'vendor');
fs.mkdirSync(vendorDir, { recursive: true });

fs.copyFileSync(
  path.join(__dirname, 'node_modules', 'jszip', 'dist', 'jszip.min.js'),
  path.join(vendorDir, 'jszip.min.js')
);
fs.copyFileSync(
  path.join(__dirname, 'node_modules', 'harfbuzzjs', 'dist', 'harfbuzz-subset.wasm'),
  path.join(vendorDir, 'harfbuzz-subset.wasm')
);

await esbuild.build({
  entryPoints: [path.join(__dirname, 'node_modules', '@lingo-reader', 'mobi-parser', 'dist', 'index.browser.mjs')],
  bundle: true,
  format: 'esm',
  minify: true,
  platform: 'browser',
  outfile: path.join(vendorDir, 'mobi-parser.mjs'),
});

// 3. 复制根目录 open-fonts/*
const fontsDstDir = path.join(distDir, 'open-fonts');
if (!fs.existsSync(fontsSrcDir)) {
  throw new Error(`未找到开源字体目录: ${fontsSrcDir}`);
}
fs.cpSync(fontsSrcDir, fontsDstDir, { recursive: true });

console.log('Build complete ->', distDir);
