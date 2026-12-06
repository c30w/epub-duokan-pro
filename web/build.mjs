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

// 补丁插件：修复上游 @lingo-reader/mobi-parser 的两处真实书库崩溃：
// 1) replaceResources 在 CSS/SVG 循环引用自身时未记录 visiting 导致 Maximum call stack size exceeded
// 2) replace() 未对 <head>/<link>/<body> 正则匹配判空导致 TypeError: Cannot read properties of null
const patchMobiParserPlugin = {
  name: 'patch-mobi-parser',
  setup(build) {
    build.onLoad({ filter: /@lingo-reader[\\/]mobi-parser[\\/]dist[\\/]index\.browser\.mjs$/ }, async (args) => {
      let src = await fs.promises.readFile(args.path, 'utf8');
      // Fix 1: replaceResources 防无限递归（递归前占位）
      src = src.replace(
        'if (this.resourceCache.has(matched)) {\n          return this.resourceCache.get(matched);\n        }',
        'if (this.resourceCache.has(matched)) {\n          return this.resourceCache.get(matched);\n        }\n        this.resourceCache.set(matched, "");'
      );
      // Fix 2: replace() 安全判空，兼容无 <head>、单引号 href、非 kindle 资源 <link> 与无 <body>
      src = src.replace(
        `  replace(str) {
    const cssUrls = [];
    const head = str.match(/<head[^>]*>([\\s\\S]*)<\\/head>/i)[1];
    const links = head.match(/<link[^>]*>/gi) ?? [];
    for (const link of links) {
      const linkHref = link.match(/href="([^"]*)"/i)[1];
      const id = link.match(kindleResourceRegex)[2];
      const href = this.replaceResources(linkHref);
      cssUrls.push({
        id,
        href
      });
    }
    const body = str.match(/<body[^>]*>([\\s\\S]*)<\\/body>/i)[1];
    const bodyReplaced = this.replaceResources(body);
    return {
      html: bodyReplaced,
      css: cssUrls
    };
  }`,
        `  replace(str) {
    const cssUrls = [];
    const head = str.match(/<head[^>]*>([\\s\\S]*)<\\/head>/i)?.[1] ?? "";
    const links = head.match(/<link[^>]*>/gi) ?? [];
    for (const link of links) {
      const linkHref = link.match(/href=["']([^"']*)["']/i)?.[1];
      if (!linkHref) continue;
      const idMatch = linkHref.match(kindleResourceRegex);
      if (!idMatch) continue;
      const id = idMatch[2];
      const href = this.replaceResources(linkHref);
      if (href) {
        cssUrls.push({ id, href });
      }
    }
    const body = str.match(/<body[^>]*>([\\s\\S]*)<\\/body>/i)?.[1] ?? str;
    const bodyReplaced = this.replaceResources(body);
    return {
      html: bodyReplaced,
      css: cssUrls
    };
  }`
      );
      return { contents: src, loader: 'js' };
    });
  }
};

await esbuild.build({
  entryPoints: [path.join(__dirname, 'node_modules', '@lingo-reader', 'mobi-parser', 'dist', 'index.browser.mjs')],
  bundle: true,
  format: 'esm',
  minify: true,
  platform: 'browser',
  plugins: [patchMobiParserPlugin],
  outfile: path.join(vendorDir, 'mobi-parser.mjs'),
});

// 3. 复制根目录 open-fonts/*
const fontsDstDir = path.join(distDir, 'open-fonts');
if (!fs.existsSync(fontsSrcDir)) {
  throw new Error(`未找到开源字体目录: ${fontsSrcDir}`);
}
fs.cpSync(fontsSrcDir, fontsDstDir, { recursive: true });

console.log('Build complete ->', distDir);
