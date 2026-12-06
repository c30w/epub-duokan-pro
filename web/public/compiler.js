// compiler.js - 浏览器端多看精排 EPUB 双端编译器（1:1 复刻 duokan_epub_compiler.py 核心逻辑）
import { subsetFont } from './subsetter.js';

const GENERIC_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy',
  'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace',
  'inherit', 'initial', 'unset', 'revert', 'auto'
]);

const MEDIA_TYPES = {
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

const BASE_CHARS =
  '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ' +
  ' \t\r\n.,;:!?"\'()[]{}<>/-_=+*&^%$#@~`|' +
  '，。、；：？！“”‘’（）《》【】—…·～·';

// 内存字体缓存：避免批量转换多本书时重复下载同一款开源字体
const fontBinaryCache = new Map();

function posixDirname(p) {
  const idx = p.lastIndexOf('/');
  return idx === -1 ? '' : p.slice(0, idx);
}

function posixBasename(p) {
  const idx = p.lastIndexOf('/');
  return idx === -1 ? p : p.slice(idx + 1);
}

function posixJoin(a, b) {
  if (!a) return b.replace(/^\/+/, '');
  return `${a.replace(/\/+$/, '')}/${b.replace(/^\/+/, '')}`;
}

function posixRelative(fromDir, toPath) {
  const fromParts = fromDir ? fromDir.split('/').filter(Boolean) : [];
  const toParts = toPath.split('/').filter(Boolean);
  let i = 0;
  while (i < fromParts.length && i < toParts.length && fromParts[i] === toParts[i]) {
    i++;
  }
  const ups = new Array(fromParts.length - i).fill('..');
  return [...ups, ...toParts.slice(i)].join('/');
}

function getExtLower(filename) {
  const idx = filename.lastIndexOf('.');
  return idx === -1 ? '' : filename.slice(idx).toLowerCase();
}

export function classifySlot(familyName) {
  const n = familyName.trim();
  if (/^(times|times new roman|georgia|garamond|ebgaramond|palatino|cambria|baskerville)$/i.test(n)) {
    return 'western_serif';
  }
  if (/xihei|细黑|light|code|consolas|courier|inconsolata|mying|英黑|dk-xiheiti|dk-code|^xht$|^xh$/i.test(n)) {
    return 'xihei';
  }
  if (/pingfang|苹方|hiragino|heiti|heiiti|黑体|黑|sans|gothic|雅黑|yahei|lanting|兰亭|fzlth|fzltzh|fzhei|sthei|shanghei|dengxian|等线|hyqh|qihei|^lth$|^hei$|dk-heiti|^h1$|^h1\s|^ht$|^(?:arial|helvetica|verdana|lucida grande|geneva)$/i.test(n)) {
    return 'heiti';
  }
  if (/fangsong|仿宋|fssong|fzfs|fzfangsong|stfangsong|stfang|dk-fangsong|^fs$/i.test(n)) {
    return 'fangsong';
  }
  if (/kaiti|楷体|楷|wenkai|标楷|biaukai|\\6a19\\6977\\9ad4|fzkai|fzkt|hykt|stkaiti|stkai|mkai|dk-kaiti|^kai$|^kt$|^ktpy$|^xk$/i.test(n)) {
    return 'kaiti';
  }
  if (/yuanti|圆体|幼圆|youyuan|yuan|fzyt|hyyt|fzxy|^fzy\d*|^yt$/i.test(n)) {
    return 'yuanti';
  }
  if (/biaosong|标宋|xiaobiao|fzxbs|fzbs|fzlb|stzhongsong|中宋|隶书|加粗|serifsc-bold|^dbs$|^bs$|^ls$|^xbs$|shusong|书宋|huali|华隶|dk-xiaobiaosong|^h2$|^h2\s|^h3$|^h3\s/i.test(n)) {
    return 'biaosong';
  }
  if (/songti|宋体|宋|song|mincho|明体|明朝|fzsong|stsong|simsun|nsimsun|dk-songti|dk-serif|華新|华新|^zw$|^zw-|^st$/i.test(n)) {
    return 'songti';
  }
  return 'songti';
}

function stripBrokenFontFaces(cssText, existingFontBasenames, embeddedWhitelist) {
  return cssText.replace(/@font-face\s*\{([^}]+)\}/gi, (block, body) => {
    const famMatch = body.match(/font-family\s*:\s*["']?([^;"'\r\n]+)["']?/i);
    const urls = [...body.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)].map(m => m[1]);
    let hasReal = false;
    for (const u of urls) {
      const cleanU = u.split('?')[0].split('#')[0];
      if (/^(res:|http:|https:|file:)/i.test(cleanU)) continue;
      let decoded = cleanU;
      try {
        decoded = decodeURIComponent(cleanU);
      } catch {
        // ignore malformed percent encoding
      }
      const base = posixBasename(decoded.replace(/\\/g, '/')).toLowerCase();
      if (existingFontBasenames.has(base)) {
        hasReal = true;
        break;
      }
    }
    if (hasReal) {
      if (famMatch) {
        embeddedWhitelist.add(famMatch[1].trim());
      }
      return block;
    }
    return '/* removed broken @font-face */';
  });
}

function extractAndRewriteFamilies(cssText, embeddedWhitelist, usedSlots, familyToSlot, rewriteMap = null) {
  // 允许匹配 HTML 行内 style 中的实体引号（如 &#39; / &quot;），避免在实体分号处提前截断
  return cssText.replace(/(font-family\s*:\s*)((?:&#\d+;|&[a-z]+;|[^;}{])*)(;?)/gi, (full, prefix, rawVal, semi) => {
    const hasImportant = /!important\s*$/i.test(rawVal);
    const valClean = rawVal
      .replace(/!important\s*$/i, '')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&quot;/gi, '"')
      .trim();
    if (!valClean || valClean.toLowerCase() === 'none') {
      return '';
    }
    const items = valClean.split(',').map(x => x.trim());
    const newItems = [];
    for (const it of items) {
      const clean = it.trim().replace(/^["']+|["']+$/g, '').trim();
      if (!clean || clean.toLowerCase() === 'none') continue;
      if (GENERIC_FAMILIES.has(clean.toLowerCase()) || embeddedWhitelist.has(clean)) {
        newItems.push(it);
        continue;
      }
      const slot = classifySlot(clean);
      if (slot === 'western_serif') {
        usedSlots.add('songti');
        familyToSlot.set(clean, 'western_serif');
        newItems.push(it);
        if (rewriteMap && rewriteMap.songti) {
          newItems.push(`"${rewriteMap.songti}"`);
        }
      } else {
        usedSlots.add(slot);
        familyToSlot.set(clean, slot);
        if (rewriteMap && rewriteMap[slot]) {
          const mapped = `"${rewriteMap[slot]}"`;
          if (!newItems.includes(mapped)) {
            newItems.push(mapped);
          }
          newItems.push(it);
        } else {
          newItems.push(it);
        }
      }
    }
    if (newItems.length === 0) return '';
    return prefix + newItems.join(', ') + (hasImportant ? ' !important' : '') + semi;
  });
}

function upgradeDuokanXhtml(htmlText, patchCssRel) {
  let out = htmlText;
  if (!out.includes('xmlns:epub=')) {
    out = out.replace(/(<html\b[^>]*)(>)/i, '$1 xmlns:epub="http://www.idpf.org/2007/ops"$2');
  }
  out = out.replace(
    /(<a\b[^>]*class\s*=\s*["'][^"']*duokan-footnote[^"']*["'](?![^>]*epub:type)[^>]*)(>)/gi,
    '$1 epub:type="noteref"$2'
  );
  out = out.replace(
    /(<li\b[^>]*class\s*=\s*["'][^"']*duokan-footnote-item[^"']*["'](?![^>]*epub:type)[^>]*)(>)/gi,
    '$1 epub:type="footnote"$2'
  );
  const linkTag = `  <link rel="stylesheet" type="text/css" href="${patchCssRel}" />\n`;
  if (!out.includes(patchCssRel) && /<\/head>/i.test(out)) {
    out = out.replace(/(<\/head>)/i, `${linkTag}$1`);
  }
  return out;
}

function fixOpf(opfText, addManifestItems, hasCjk) {
  let out = opfText;
  if (hasCjk) {
    if (/<dc:language[^>]*>[^<]*<\/dc:language>/i.test(out)) {
      out = out.replace(/<dc:language([^>]*)>[^<]*<\/dc:language>/i, '<dc:language$1>zh-CN</dc:language>');
    } else {
      out = out.replace(/(<\/metadata>)/i, '  <dc:language>zh-CN</dc:language>\n$1');
    }
  }
  if (addManifestItems.length > 0) {
    const entries = [];
    for (const [itemId, href, mediaType] of addManifestItems) {
      if (!out.includes(`href="${href}"`)) {
        entries.push(`    <item id="${itemId}" href="${href}" media-type="${mediaType}"/>`);
      }
    }
    if (entries.length > 0) {
      out = out.replace(/(<\/manifest>)/i, `${entries.join('\n')}\n$1`);
    }
  }
  return out;
}

async function fetchFontBytes(manifest, slotName, onLog) {
  const slotInfo = manifest.slots[slotName];
  if (!slotInfo) return null;
  const url = `${manifest.basePath}${slotInfo.file}`;
  if (fontBinaryCache.has(url)) {
    return fontBinaryCache.get(url);
  }
  const sizeMB = (slotInfo.size / 1024 / 1024).toFixed(1);
  onLog(`  [加载字库] ${slotInfo.display} (${sizeMB} MB，首次加载后自动缓存)...`);
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`下载开源字体失败 (${resp.status}): ${slotInfo.file}`);
  }
  const bytes = new Uint8Array(await resp.arrayBuffer());
  fontBinaryCache.set(url, bytes);
  return bytes;
}

async function findOpfRelpath(zip) {
  const containerEntry = zip.file('META-INF/container.xml');
  if (containerEntry) {
    const txt = await containerEntry.async('string');
    const m = txt.match(/full-path\s*=\s*["']([^"']+)["']/i);
    if (m) return m[1].replace(/\\/g, '/').replace(/^\/+/, '');
  }
  for (const rel of Object.keys(zip.files)) {
    if (!zip.files[rel].dir && rel.toLowerCase().endsWith('.opf')) {
      return rel.replace(/\\/g, '/');
    }
  }
  throw new Error('未找到 EPUB 的 .opf 元数据文件，请确认输入文件为标准 EPUB');
}

/**
 * 构建单个目标端 EPUB（'kindle' 或 'koreader'）
 * @param {ArrayBuffer} epubBuffer
 * @param {'kindle'|'koreader'} targetMode
 * @param {object} manifest fonts-manifest.json
 * @param {(msg: string) => void} onLog
 * @returns {Promise<{ blob: Blob, stats: object }>}
 */
export async function buildEpubTarget(epubBuffer, targetMode, manifest, onLog = () => {}) {
  const JSZip = window.JSZip;
  if (!JSZip) throw new Error('JSZip 未加载');

  const srcZip = await JSZip.loadAsync(epubBuffer);
  const opfRel = await findOpfRelpath(srcZip);
  const opfDirRel = posixDirname(opfRel);

  // 1. 统计书内真实存在的字体文件
  const existingFonts = new Set();
  const fileNames = Object.keys(srcZip.files).filter(k => !srcZip.files[k].dir);
  for (const name of fileNames) {
    const low = name.toLowerCase();
    if (/\.(ttf|otf|woff|woff2)$/.test(low)) {
      existingFonts.add(posixBasename(low));
    }
  }

  const internalNames = {};
  for (const [slot, info] of Object.entries(manifest.slots)) {
    internalNames[slot] = info.family;
  }

  const embeddedWhitelist = new Set();
  const usedSlots = new Set(['songti']);
  const familyToSlot = new Map();
  const allChars = new Set([...BASE_CHARS]);
  let hasCjk = false;
  let hasBlockquote = false;
  let hasCaption = false;
  let hasFootnote = false;

  const rewriteMap = targetMode === 'koreader' ? internalNames : null;
  const updatedTexts = new Map();

  // 2. 第一遍：清洗 CSS 失效 @font-face，识别内嵌白名单与外部字体，收集字符与语义标签
  for (const rel of fileNames) {
    const low = rel.toLowerCase();
    if (low.endsWith('.css')) {
      let txt = await srcZip.file(rel).async('string');
      txt = stripBrokenFontFaces(txt, existingFonts, embeddedWhitelist);
      txt = extractAndRewriteFamilies(txt, embeddedWhitelist, usedSlots, familyToSlot, rewriteMap);
      updatedTexts.set(rel, txt);
    } else if (/\.(xhtml|html|htm)$/.test(low)) {
      let txt = await srcZip.file(rel).async('string');
      const plain = txt.replace(/<[^>]+>/g, '');
      if (/[\u4e00-\u9fff]/.test(plain)) {
        hasCjk = true;
      }
      if (!hasBlockquote && /<blockquote\b/i.test(txt)) {
        hasBlockquote = true;
      }
      if (!hasCaption && /<figcaption\b|duokan-image-(?:main|sub)title/i.test(txt)) {
        hasCaption = true;
      }
      if (!hasFootnote && /epub:type\s*=\s*["'](?:footnote|rearnote|endnote)["']|duokan-footnote-content|class\s*=\s*["'][^"']*(?:fnote|zhusi|zhushi)[^"']*["']/i.test(txt)) {
        hasFootnote = true;
      }
      if (targetMode === 'kindle') {
        for (const ch of plain) {
          allChars.add(ch);
        }
      }
      if (/<style\b/i.test(txt)) {
        txt = txt.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_, open, body, close) => {
          let s = stripBrokenFontFaces(body, existingFonts, embeddedWhitelist);
          s = extractAndRewriteFamilies(s, embeddedWhitelist, usedSlots, familyToSlot, rewriteMap);
          return open + s + close;
        });
      }
      if (/font-family/i.test(txt)) {
        txt = extractAndRewriteFamilies(txt, embeddedWhitelist, usedSlots, familyToSlot, rewriteMap);
      }
      updatedTexts.set(rel, txt);
    }
  }

  // 按需启用语义角色槽位（仅在书内实际存在引用/图注/脚注时才嵌入，避免无用字体导致体积膨胀）
  if (hasBlockquote && manifest.slots.kaiti) usedSlots.add('kaiti');
  if ((hasCaption || hasFootnote) && manifest.slots.fangsong) usedSlots.add('fangsong');

  // 3. 生成补丁 CSS（及 Kindle 模式子集化字体）
  const patchCssOpfRel = 'dk_duokan_patch.css';
  const patchCssFullRel = posixJoin(opfDirRel, patchCssOpfRel);
  const manifestAdds = [['dk_duokan_patch_css', patchCssOpfRel, 'text/css']];
  const addedBinaries = new Map();

  const cssLines = [
    '/* Duokan Fidelity Patch (Additive Only) */',
    '@namespace epub "http://www.idpf.org/2007/ops";'
  ];
  let subsetTotalKB = 0;

  const formatFontStack = (names, fallbackGeneric = 'serif') => {
    const uniq = [];
    for (const n of names) {
      if (n && !uniq.includes(n)) uniq.push(n);
    }
    return [...uniq.map(n => `"${n}"`), fallbackGeneric].join(', ');
  };

  if (targetMode === 'koreader') {
    const songF = internalNames.songti || 'serif';
    const kaiF = internalNames.kaiti || songF;
    const fangF = internalNames.fangsong || songF;
    const fbF = internalNames.fallbackCJK || songF;
    const songBase = songF.replace(/\s+Medium$/i, '');
    const kaiBase = kaiF.replace(/\s+Medium$/i, '');

    cssLines.push(`body { font-family: ${formatFontStack([songF, songBase, fbF])}; }`);
    cssLines.push(`blockquote { font-family: ${formatFontStack([kaiF, kaiBase, songF])}; }`);
    cssLines.push(`figcaption, .duokan-image-maintitle, .duokan-image-subtitle { font-family: ${formatFontStack([fangF, songF])}; font-size: 0.88em; }`);
    cssLines.push(`ol.duokan-footnote-content, aside[epub|type="footnote"], div[epub|type="footnote"], p[epub|type="footnote"] { font-family: ${formatFontStack([fangF, songF])}; font-size: 0.88em; }`);
  } else {
    const charsStr = [...allChars].join('');
    onLog(`  [字符统计] 全书去重字符 ${allChars.size} 个，按需启用 ${usedSlots.size} 个字体槽位，开始 WASM 精准子集化...`);
    const slotEmbeddedRel = new Map();

    for (const slot of [...usedSlots].sort()) {
      const slotInfo = manifest.slots[slot];
      if (!slotInfo) continue;
      const rawBytes = await fetchFontBytes(manifest, slot, onLog);
      if (!rawBytes) continue;

      let ext = getExtLower(slotInfo.file);
      if (ext !== '.ttf' && ext !== '.otf') ext = '.ttf';

      const t0 = performance.now();
      const subsetBytes = await subsetFont(rawBytes, charsStr);
      const elapsed = Math.round(performance.now() - t0);
      const kb = subsetBytes.byteLength / 1024;
      subsetTotalKB += kb;

      const outFname = `dk_${slot}${ext}`;
      const relFromOpf = `dk_fonts/${outFname}`;
      const fullRel = posixJoin(opfDirRel, relFromOpf);
      addedBinaries.set(fullRel, subsetBytes);

      slotEmbeddedRel.set(slot, [relFromOpf, ext === '.ttf' ? 'truetype' : 'opentype']);
      manifestAdds.push([`dk_font_${slot}`, relFromOpf, MEDIA_TYPES[ext] || 'font/ttf']);
      onLog(`  [子集字体] ${slot} (${slotInfo.file}) -> ${kb.toFixed(1)} KB (${elapsed} ms)`);
    }

    onLog(`  [子集总计] ${(subsetTotalKB / 1024).toFixed(2)} MB`);

    for (const [slot, [relP, fmt]] of slotEmbeddedRel.entries()) {
      cssLines.push(`@font-face { font-family: "DK-SLOT-${slot.toUpperCase()}"; src: url("${relP}") format("${fmt}"); }`);
    }

    for (const [fam, slot] of [...familyToSlot.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (embeddedWhitelist.has(fam)) continue;
      const targetSlot = slot === 'western_serif' ? 'songti' : slot;
      if (slotEmbeddedRel.has(targetSlot)) {
        const [relP, fmt] = slotEmbeddedRel.get(targetSlot);
        cssLines.push(`@font-face { font-family: "${fam}"; src: url("${relP}") format("${fmt}"); }`);
      }
    }

    const kaiStack = slotEmbeddedRel.has('kaiti') ? '"DK-SLOT-KAITI", "DK-SLOT-SONGTI", serif' : '"DK-SLOT-SONGTI", serif';
    const fangStack = slotEmbeddedRel.has('fangsong') ? '"DK-SLOT-FANGSONG", "DK-SLOT-SONGTI", serif' : '"DK-SLOT-SONGTI", serif';

    cssLines.push('body { font-family: "DK-SLOT-SONGTI", serif; }');
    cssLines.push(`blockquote { font-family: ${kaiStack}; }`);
    cssLines.push(`figcaption, .duokan-image-maintitle, .duokan-image-subtitle { font-family: ${fangStack}; font-size: 0.88em; }`);
    cssLines.push(`ol.duokan-footnote-content, aside[epub|type="footnote"], div[epub|type="footnote"], p[epub|type="footnote"] { font-family: ${fangStack}; font-size: 0.88em; }`);
  }

  // 通用多看图文防拆页、分页、链接与下划线样式修复（不破坏原书精排布局）
  cssLines.push('body { page-break-before: auto; break-before: auto; }');
  cssLines.push('img, svg { max-width: 100%; height: auto; }');
  cssLines.push('.duokan-image-single, figure { page-break-inside: avoid; break-inside: avoid; }');
  cssLines.push('h1, h2, h3, h4 { page-break-after: avoid; break-after: avoid; }');
  cssLines.push('a[href] { color: inherit; text-decoration: underline; text-underline-offset: 2px; }');
  cssLines.push('nav[epub|type="toc"] a[href] { text-decoration: none; }');
  cssLines.push('a.duokan-footnote, a[epub|type="noteref"] { text-decoration: underline !important; vertical-align: super; font-size: 0.78em; line-height: 1; }');
  cssLines.push('sup a.duokan-footnote, sup a[epub|type="noteref"], .math-super a[epub|type="noteref"] { vertical-align: baseline; font-size: 1em; }');
  cssLines.push('u, ins { text-decoration-thickness: 1px; text-underline-offset: 0.15em; }');
  updatedTexts.set(patchCssFullRel, cssLines.join('\n') + '\n');

  // 4. 升级全部 XHTML（弹窗脚注 + 挂载补丁 CSS）
  for (const rel of fileNames) {
    if (/\.(xhtml|html|htm)$/i.test(rel)) {
      const htmlDir = posixDirname(rel);
      const relToPatch = posixRelative(htmlDir, patchCssFullRel);
      const prev = updatedTexts.has(rel) ? updatedTexts.get(rel) : await srcZip.file(rel).async('string');
      updatedTexts.set(rel, upgradeDuokanXhtml(prev, relToPatch));
    }
  }

  // 5. 更新 OPF（zh-CN + manifest）
  const opfTxt = await srcZip.file(opfRel).async('string');
  updatedTexts.set(opfRel, fixOpf(opfTxt, manifestAdds, hasCjk));

  // 6. 严格按 EPUB3 / Send to Kindle 规范打包：mimetype 首位且 STORE 无压缩
  const outZip = new JSZip();
  outZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  const allPaths = new Set([...fileNames, ...updatedTexts.keys(), ...addedBinaries.keys()]);
  allPaths.delete('mimetype');

  for (const rel of [...allPaths].sort()) {
    if (addedBinaries.has(rel)) {
      outZip.file(rel, addedBinaries.get(rel), { compression: 'DEFLATE' });
    } else if (updatedTexts.has(rel)) {
      outZip.file(rel, updatedTexts.get(rel), { compression: 'DEFLATE' });
    } else {
      const raw = await srcZip.file(rel).async('uint8array');
      outZip.file(rel, raw, { compression: 'DEFLATE' });
    }
  }

  const blob = await outZip.generateAsync({
    type: 'blob',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  if (embeddedWhitelist.size > 0) {
    onLog(`  [保留原书内嵌字体] ${[...embeddedWhitelist].sort().join(', ')}`);
  }
  if (familyToSlot.size > 0) {
    const summary = [...familyToSlot.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, v]) => `${k}→${v}`)
      .join(', ');
    onLog(`  [多看智能归槽] ${summary}`);
  }

  return {
    blob,
    stats: {
      uniqueChars: allChars.size,
      subsetTotalKB,
      whitelistCount: embeddedWhitelist.size,
      mappedCount: familyToSlot.size
    }
  };
}
