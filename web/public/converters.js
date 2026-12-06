// converters.js - 纯浏览器端 AZW3 / MOBI / FB2(.zip) -> 标准 EPUB 3 前置转换器
// 转换产出标准 EPUB ArrayBuffer，无缝衔接 compiler.js 多看双端编译引擎

let mobiParserModulePromise = null;

async function getMobiParser() {
  if (!mobiParserModulePromise) {
    mobiParserModulePromise = import('./vendor/mobi-parser.mjs');
  }
  return mobiParserModulePromise;
}

export function detectFormat(filename) {
  const low = String(filename || '').toLowerCase();
  if (low.endsWith('.kepub.epub') || low.endsWith('.kepub')) return 'kepub';
  if (low.endsWith('.epub')) return 'epub';
  if (low.endsWith('.azw3') || low.endsWith('.kf8')) return 'azw3';
  if (low.endsWith('.mobi') || low.endsWith('.azw') || low.endsWith('.prc')) return 'mobi';
  if (low.endsWith('.fb2.zip')) return 'fb2zip';
  if (low.endsWith('.fb2')) return 'fb2';
  return 'unknown';
}

export function stripBookExt(filename) {
  return String(filename || 'book')
    .replace(/\.kepub\.epub$/i, '')
    .replace(/\.fb2\.zip$/i, '')
    .replace(/\.(epub|kepub|azw3|kf8|mobi|azw|prc|fb2)$/i, '');
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function guessImageExt(mime, bytes) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('png')) return ['.png', 'image/png'];
  if (m.includes('gif')) return ['.gif', 'image/gif'];
  if (m.includes('webp')) return ['.webp', 'image/webp'];
  if (m.includes('svg')) return ['.svg', 'image/svg+xml'];
  if (m.includes('jpeg') || m.includes('jpg')) return ['.jpg', 'image/jpeg'];
  if (bytes && bytes.length >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return ['.png', 'image/png'];
    }
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      return ['.gif', 'image/gif'];
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      return ['.jpg', 'image/jpeg'];
    }
  }
  return ['.jpg', 'image/jpeg'];
}

function base64ToUint8Array(b64) {
  const clean = b64.replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function wrapXhtml(title, bodyHtml, cssHrefs = []) {
  const links = cssHrefs
    .map(href => `  <link rel="stylesheet" type="text/css" href="${escapeXml(href)}" />`)
    .join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head>
  <meta charset="utf-8" />
  <title>${escapeXml(title)}</title>
${links}
</head>
<body>
${bodyHtml}
</body>
</html>
`;
}

/**
 * 将章节、样式、图片与目录组装为标准 EPUB 3（兼容 EPUB 2 NCX）
 */
async function assembleStandardEpub({ metadata, chapters, styles, images, coverImage, toc }) {
  const JSZip = window.JSZip;
  if (!JSZip) throw new Error('JSZip 未加载');

  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`
  );

  const manifestItems = [];
  const spineItems = [];

  // 1. 封面（若有）
  let coverMeta = '';
  if (coverImage) {
    zip.file(`OEBPS/${coverImage.href}`, coverImage.bytes);
    manifestItems.push(
      `    <item id="cover-image" href="${escapeXml(coverImage.href)}" media-type="${coverImage.mime}" properties="cover-image"/>`
    );
    coverMeta = `    <meta name="cover" content="cover-image"/>`;
    const coverXhtml = wrapXhtml(
      metadata.title || 'Cover',
      `<div style="text-align:center;margin:0;padding:0;"><img src="../${escapeXml(coverImage.href)}" alt="Cover" style="max-width:100%;max-height:100vh;"/></div>`
    );
    zip.file('OEBPS/Text/cover.xhtml', coverXhtml);
    manifestItems.push('    <item id="cover-page" href="Text/cover.xhtml" media-type="application/xhtml+xml"/>');
    spineItems.push('    <itemref idref="cover-page"/>');
  }

  // 2. 图片资源
  for (const img of images) {
    zip.file(`OEBPS/${img.href}`, img.bytes);
    manifestItems.push(
      `    <item id="${escapeXml(img.id)}" href="${escapeXml(img.href)}" media-type="${img.mime}"/>`
    );
  }

  // 3. CSS 样式
  for (const st of styles) {
    zip.file(`OEBPS/${st.href}`, st.css);
    manifestItems.push(
      `    <item id="${escapeXml(st.id)}" href="${escapeXml(st.href)}" media-type="text/css"/>`
    );
  }

  // 4. 章节 XHTML
  for (const ch of chapters) {
    zip.file(`OEBPS/${ch.href}`, ch.xhtml);
    manifestItems.push(
      `    <item id="${escapeXml(ch.id)}" href="${escapeXml(ch.href)}" media-type="application/xhtml+xml"/>`
    );
    spineItems.push(`    <itemref idref="${escapeXml(ch.id)}"/>`);
  }

  // 5. 生成目录 nav.xhtml 与 toc.ncx
  const effectiveToc = toc.length > 0
    ? toc
    : chapters.map((ch, idx) => ({ label: ch.title || `第 ${idx + 1} 章`, href: ch.href }));

  const navLis = effectiveToc
    .map(item => `      <li><a href="${escapeXml(item.href)}">${escapeXml(item.label)}</a></li>`)
    .join('\n');
  const navXhtml = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><meta charset="utf-8"/><title>目录</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
${navLis}
    </ol>
  </nav>
</body>
</html>
`;
  zip.file('OEBPS/nav.xhtml', navXhtml);
  manifestItems.push('    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>');

  const ncxPoints = effectiveToc
    .map(
      (item, idx) => `    <navPoint id="navPoint-${idx + 1}" playOrder="${idx + 1}">
      <navLabel><text>${escapeXml(item.label)}</text></navLabel>
      <content src="${escapeXml(item.href)}"/>
    </navPoint>`
    )
    .join('\n');
  const bookUuid = metadata.identifier || `urn:uuid:duopub-${Date.now()}`;
  const tocNcx = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(bookUuid)}"/>
    <meta name="dtb:depth" content="1"/>
  </head>
  <docTitle><text>${escapeXml(metadata.title || 'Untitled')}</text></docTitle>
  <navMap>
${ncxPoints}
  </navMap>
</ncx>
`;
  zip.file('OEBPS/toc.ncx', tocNcx);
  manifestItems.push('    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>');

  // 6. content.opf
  const title = metadata.title || 'Untitled';
  const author = Array.isArray(metadata.author)
    ? metadata.author.filter(Boolean).join(', ')
    : (metadata.author || '');
  const lang = metadata.language || 'zh-CN';
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escapeXml(bookUuid)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    ${author ? `<dc:creator>${escapeXml(author)}</dc:creator>` : ''}
    <dc:language>${escapeXml(lang)}</dc:language>
    ${metadata.publisher ? `<dc:publisher>${escapeXml(metadata.publisher)}</dc:publisher>` : ''}
    ${metadata.description ? `<dc:description>${escapeXml(metadata.description)}</dc:description>` : ''}
    <meta property="dcterms:modified">${modified}</meta>
${coverMeta}
  </metadata>
  <manifest>
${manifestItems.join('\n')}
  </manifest>
  <spine toc="ncx">
${spineItems.join('\n')}
  </spine>
</package>
`;
  zip.file('OEBPS/content.opf', opf);

  return zip.generateAsync({
    type: 'arraybuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });
}

/**
 * 将 AZW3 (KF8) / MOBI / PRC 转为标准 EPUB 3 ArrayBuffer
 */
async function convertMobiLikeToEpub(arrayBuffer, fmt, filename, onLog) {
  const { initKf8File, initMobiFile } = await getMobiParser();
  const u8 = new Uint8Array(arrayBuffer);

  let parser = null;
  let actualType = fmt;

  // AZW3 优先 KF8，若失败自动尝试 MOBI6；MOBI 优先尝试 KF8（兼容双核 MOBI/KF8），再回退 MOBI6
  try {
    parser = await initKf8File(u8);
    actualType = 'KF8/AZW3';
  } catch {
    parser = await initMobiFile(u8);
    actualType = 'MOBI';
  }

  try {
    const meta = parser.getMetadata ? parser.getMetadata() : {};
    const spine = parser.getSpine ? parser.getSpine() : [];
    onLog(`  [格式解包] ${actualType} 书名「${meta.title || stripBookExt(filename)}」，共 ${spine.length} 个章节`);

    const blobUrlToHref = new Map();
    const images = [];
    const styles = [];
    let imgCounter = 0;
    let cssCounter = 0;

    async function captureBlob(blobUrl, kind) {
      if (!blobUrl || !blobUrl.startsWith('blob:')) return null;
      if (blobUrlToHref.has(blobUrl)) return blobUrlToHref.get(blobUrl);
      try {
        const resp = await fetch(blobUrl);
        if (!resp.ok) return null;
        if (kind === 'css') {
          const cssText = await resp.text();
          cssCounter++;
          const id = `style_${cssCounter}`;
          const href = `Styles/${id}.css`;
          styles.push({ id, href, css: cssText });
          blobUrlToHref.set(blobUrl, href);
          return href;
        }
        const mime = resp.headers.get('content-type') || '';
        const bytes = new Uint8Array(await resp.arrayBuffer());
        const [ext, resolvedMime] = guessImageExt(mime, bytes);
        imgCounter++;
        const id = `img_${imgCounter}`;
        const href = `Images/${id}${ext}`;
        images.push({ id, href, mime: resolvedMime, bytes });
        blobUrlToHref.set(blobUrl, href);
        return href;
      } catch {
        return null;
      }
    }

    // 封面
    let coverImage = null;
    if (parser.getCoverImage) {
      const coverUrl = parser.getCoverImage();
      if (coverUrl && coverUrl.startsWith('blob:')) {
        try {
          const resp = await fetch(coverUrl);
          if (resp.ok) {
            const bytes = new Uint8Array(await resp.arrayBuffer());
            const [ext, mime] = guessImageExt(resp.headers.get('content-type'), bytes);
            coverImage = { href: `Images/cover${ext}`, mime, bytes };
          }
        } catch {
          // ignore cover failure
        }
      }
    }

    // 第一遍：提取所有章节与资源，先完整建立 spineIdToHref 映射
    const rawChapters = [];
    const spineIdToHref = new Map();

    for (let i = 0; i < spine.length; i++) {
      const chInfo = spine[i];
      const loaded = parser.loadChapter(chInfo.id);
      if (!loaded || !loaded.html) continue;

      const cssHrefsForChapter = [];
      if (Array.isArray(loaded.css)) {
        for (const cssPart of loaded.css) {
          const savedHref = await captureBlob(cssPart.href, 'css');
          if (savedHref) cssHrefsForChapter.push(`../${savedHref}`);
        }
      }

      // 提取 HTML 中所有 blob: URL（主要是图片）并替换为相对路径
      let html = loaded.html;
      const blobMatches = [...new Set([...html.matchAll(/blob:[^\s"'<>)]+/g)].map(m => m[0]))];
      for (const bUrl of blobMatches) {
        const savedHref = await captureBlob(bUrl, 'image');
        if (savedHref) {
          html = html.split(bUrl).join(`../${savedHref}`);
        }
      }

      // 剥离外层 <html>/<body> 避免嵌套
      const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
      const innerHtml = bodyMatch ? bodyMatch[1] : html;

      const chId = `ch_${String(i + 1).padStart(4, '0')}`;
      const chHref = `Text/${chId}.xhtml`;
      spineIdToHref.set(String(chInfo.id), chHref);

      const hTitle = (innerHtml.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i)?.[1] || '')
        .replace(/<[^>]+>/g, '')
        .trim();

      rawChapters.push({
        id: chId,
        href: chHref,
        spineId: String(chInfo.id),
        title: hTitle || `第 ${i + 1} 章`,
        innerHtml,
        cssHrefs: cssHrefsForChapter
      });
    }

    if (rawChapters.length === 0) {
      throw new Error('未能从该 AZW3/MOBI 文件中解析出正文内容（可能受 DRM 加密保护）');
    }

    const chapterByHref = new Map(rawChapters.map(c => [c.href, c]));

    // 预处理：先补全老式 <a name> / filepos，再为每章建立 id 集合与 aid -> 已有 id 映射
    const chIdSets = new Map();
    const chAidExistingId = new Map();
    for (const ch of rawChapters) {
      ch.innerHtml = ch.innerHtml.replace(
        /(<a\b(?![^>]*\bid\s*=)[^>]*\bname\s*=\s*)(["'])([^"']+)\2/gi,
        '$1$2$3$2 id="$3"'
      );
      ch.innerHtml = ch.innerHtml.replace(
        /(<a\b(?![^>]*\bhref\s*=)[^>]*?)\bfilepos\s*=\s*(["']?)(\d+)\2/gi,
        '$1href="filepos:$3"'
      );

      const idSet = new Set();
      for (const m of ch.innerHtml.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)) {
        idSet.add(m[1]);
      }
      chIdSets.set(ch.href, idSet);

      const aidMap = new Map();
      for (const m of ch.innerHtml.matchAll(/<[a-z][a-z0-9]*\b([^>]*\baid\s*=\s*["']([^"']+)["'][^>]*)>/gi)) {
        const attrs = m[1];
        const aidVal = m[2];
        const idm = attrs.match(/\bid\s*=\s*["']([^"']+)["']/i);
        aidMap.set(aidVal, idm ? idm[1] : null);
      }
      chAidExistingId.set(ch.href, aidMap);
    }

    // 延迟注入表（targetHref -> Map(aidVal -> assignedId)），避免在 replace 回调内修改同一章 innerHtml 被外层赋值覆盖
    const pendingAidInjections = new Map();

    // 辅助：将 selector（#id 或 [aid="xxx"]）落位到目标章节的具体 id（不直接改写 innerHtml）
    function ensureAnchorInChapter(targetHref, selector) {
      if (!selector) return '';
      const idMatch = selector.match(/^#([A-Za-z0-9_.:-]+)$/);
      if (idMatch) return idMatch[1];

      const attrIdMatch = selector.match(/^\[id=["']?([A-Za-z0-9_.:-]+)["']?\]$/i);
      if (attrIdMatch) return attrIdMatch[1];

      const aidMatch = selector.match(/^\[aid=["']?([A-Za-z0-9_.:-]+)["']?\]$/i);
      if (aidMatch) {
        const aidVal = aidMatch[1];
        const aidMap = chAidExistingId.get(targetHref);
        if (!aidMap || !aidMap.has(aidVal)) return '';
        const existingId = aidMap.get(aidVal);
        if (existingId) return existingId;

        const newId = `dk_aid_${aidVal}`;
        aidMap.set(aidVal, newId);
        if (!pendingAidInjections.has(targetHref)) {
          pendingAidInjections.set(targetHref, new Map());
        }
        pendingAidInjections.get(targetHref).set(aidVal, newId);
        chIdSets.get(targetHref)?.add(newId);
        return newId;
      }
      return '';
    }

    // 辅助：对同章成对脚注 ID 做精准配对（绕过中文 KF8 resolveHref 多字节偏移错位/越界问题）
    function findPairedFootnoteTarget(selfId, idSet) {
      if (!selfId || !idSet) return null;
      // 1. 回跳链接：note1n / note1_back / fn1n -> note1 / fnref1
      let m = selfId.match(/^(note|fn|footnote|endnote|zhushi|zhu)[_-]?(\d+)(?:n|_n|_back|back|b)$/i);
      if (m) {
        const [, p, n] = m;
        const cands = [
          `${p}${n}`, `${p}_${n}`, `${p}-${n}`,
          `fnref${n}`, `fnref_${n}`, `noteref${n}`, `ref${n}`
        ];
        for (const c of cands) {
          if (c !== selfId && idSet.has(c)) return { targetId: c, isForward: false };
        }
      }
      // 2. 正文脚注引用：note1 / fnref1 / ref1 -> note1n / fn1 / footnote1
      m = selfId.match(/^(fnref|noteref|ref|cite)[_-]?(\d+)$/i);
      if (m) {
        const n = m[2];
        const cands = [
          `fn${n}`, `fn_${n}`, `fn-${n}`,
          `footnote${n}`, `footnote_${n}`,
          `note${n}n`, `note${n}`, `note_${n}`
        ];
        for (const c of cands) {
          if (c !== selfId && idSet.has(c)) return { targetId: c, isForward: true };
        }
      }
      m = selfId.match(/^(note|fn|footnote|endnote|zhushi|zhu)[_-]?(\d+)$/i);
      if (m) {
        const [, p, n] = m;
        const cands = [
          `${p}${n}n`, `${p}${n}_n`, `${p}${n}_back`, `${p}_${n}n`, `fnote${n}`
        ];
        for (const c of cands) {
          if (c !== selfId && idSet.has(c)) return { targetId: c, isForward: true };
        }
      }
      return null;
    }

    // 辅助：用 parser.resolveHref 将 kindle:pos: / filepos: 转为 { targetHref, anchorId }
    function resolveKindleUri(uri) {
      if (!uri || !parser.resolveHref) return null;
      try {
        const res = parser.resolveHref(uri);
        if (res && res.id !== undefined && spineIdToHref.has(String(res.id))) {
          const targetHref = spineIdToHref.get(String(res.id));
          const anchorId = ensureAnchorInChapter(targetHref, res.selector);
          return { targetHref, anchorId };
        }
      } catch {
        // ignore unresolvable
      }
      return null;
    }

    // 第二遍：解析所有章节内的 kindle: / filepos 链接，并识别脚注目标
    let resolvedLinkCount = 0;
    const footnoteTargets = new Map(); // targetHref -> Set(anchorId)

    for (const ch of rawChapters) {
      const idSet = chIdSets.get(ch.href);

      ch.innerHtml = ch.innerHtml.replace(
        /(<a\b[^>]*\bhref\s*=\s*)(["'])([^"']+)\2([^>]*>)([\s\S]*?)(<\/a>)/gi,
        (full, pre, q, rawHref, post, inner, closeTag) => {
          const href = rawHref.trim();
          const attrs = pre + post;
          const selfIdMatch = attrs.match(/\bid\s*=\s*["']([^"']+)["']/i);
          const selfId = selfIdMatch ? selfIdMatch[1] : '';
          const plainInner = inner.replace(/<[^>]+>/g, '').trim();
          const isFnLike = /^(\[\d+\]|\(\d+\)|（\d+）|[①-⑳⑴-⒇]|注\d*|\*\d*|\d{1,3})$/.test(plainInner) || /<sup\b/i.test(inner);

          let finalHref = href;
          let targetHref = ch.href;
          let targetAnchor = '';
          let paired = null;

          // 优先检查同章成对脚注 ID（精准纠偏中文 KF8 字节偏移错位与越界）
          if (selfId && (/^(kindle:|filepos:)/i.test(href) || href === '#')) {
            paired = findPairedFootnoteTarget(selfId, idSet);
          }

          if (paired) {
            resolvedLinkCount++;
            targetHref = ch.href;
            targetAnchor = paired.targetId;
            finalHref = `#${paired.targetId}`;
          } else if (/^(kindle:|filepos:)/i.test(href)) {
            const resolved = resolveKindleUri(href);
            if (resolved && (resolved.anchorId || resolved.targetHref !== ch.href)) {
              resolvedLinkCount++;
              targetHref = resolved.targetHref;
              targetAnchor = resolved.anchorId;
              const relFile = targetHref === ch.href ? '' : targetHref.replace(/^Text\//, '');
              finalHref = targetAnchor ? `${relFile}#${targetAnchor}` : relFile;
            } else {
              // 解析失败或仅落回本页无锚点时，剥离无效链接避免产生死 "#" 或 KOReader 报错
              return selfId
                ? `<span id="${selfId}" class="dk-broken-link">${inner}</span>`
                : `<span class="dk-broken-link">${inner}</span>`;
            }
          } else if (href === '#') {
            return selfId
              ? `<span id="${selfId}" class="dk-broken-link">${inner}</span>`
              : `<span class="dk-broken-link">${inner}</span>`;
          } else if (href.startsWith('#') && href.length > 1) {
            targetAnchor = href.slice(1);
          }

          // 智能识别脚注正向引用，补全 epub:type="noteref" 并记录脚注容器
          const isBackLink = paired
            ? !paired.isForward
            : /\bid\s*=\s*["'][^"']*(?:n|_back|fn|note\d+n)["']/i.test(attrs);
          const shouldMarkNoteref = paired
            ? paired.isForward
            : (isFnLike && !isBackLink && Boolean(targetAnchor));
          if (shouldMarkNoteref && targetAnchor && !/epub:type/i.test(attrs)) {
            post = ' epub:type="noteref"' + post;
            if (!footnoteTargets.has(targetHref)) footnoteTargets.set(targetHref, new Set());
            footnoteTargets.get(targetHref).add(targetAnchor);
          }

          return `${pre}${q}${finalHref}${q}${post}${inner}${closeTag}`;
        }
      );

      ch.innerHtml = ch.innerHtml.replace(/\s+filepos\s*=\s*["'][^"']*["']/gi, '');
    }

    // 目录扁平化映射（在批量注入 aid 之前先解析，使目录引用的 aid 也纳入 pendingAidInjections）
    const toc = [];
    const rawToc = parser.getToc ? parser.getToc() : [];
    function walkToc(items) {
      if (!Array.isArray(items)) return;
      for (const it of items) {
        let resolvedHref = null;
        if (it.href) {
          const resolved = resolveKindleUri(it.href);
          if (resolved) {
            resolvedHref = resolved.anchorId ? `${resolved.targetHref}#${resolved.anchorId}` : resolved.targetHref;
          }
        }
        if (it.label && resolvedHref) {
          toc.push({ label: it.label.trim(), href: resolvedHref });
        }
        if (it.children) walkToc(it.children);
      }
    }
    walkToc(rawToc);

    // 批量注入所有待落位的 [aid="..."] -> id="dk_aid_..."（不会与任何 replace 冲突覆盖）
    for (const [tHref, aidToId] of pendingAidInjections.entries()) {
      const targetCh = chapterByHref.get(tHref);
      if (!targetCh) continue;
      for (const [aidVal, newId] of aidToId.entries()) {
        const escapedAid = aidVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const tagRe = new RegExp(`(<[a-z][a-z0-9]*\\b[^>]*\\baid\\s*=\\s*["']${escapedAid}["'][^>]*)(>)`, 'i');
        targetCh.innerHtml = targetCh.innerHtml.replace(tagRe, (m, openTag, gt) => {
          if (/\bid\s*=/i.test(openTag)) return m;
          return `${openTag} id="${newId}"${gt}`;
        });
      }
    }

    // 第三遍：把脚注目标 id 提升到外层完整段落/容器（<div class="fnote"> / <p> / <li>）并标 epub:type="footnote"
    // 解决 Kindle 弹窗只抓到 <a id="note1n">[1]</a> 导致「标注无正文」的问题！
    for (const [tHref, idSet] of footnoteTargets.entries()) {
      const targetCh = chapterByHref.get(tHref);
      if (!targetCh) continue;
      for (const fid of idSet) {
        const esc = fid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const promoteIdIntoOpenTag = (openTag) => {
          let res = openTag;
          const oldIdM = res.match(/\bid\s*=\s*["']([^"']+)["']/i);
          if (oldIdM) {
            if (oldIdM[1] !== fid) {
              // 如果外层容器原本有 dk_aid_xxx，替换为语义脚注 id（并稍后不产生双 id）
              res = res.replace(/\bid\s*=\s*["'][^"']+["']/i, `id="${fid}"`);
            }
          } else {
            res += ` id="${fid}"`;
          }
          if (!/epub:type/i.test(res)) {
            res += ' epub:type="footnote"';
          }
          return res;
        };

        // 情形 1：<div class="fnote"...><p...><a id="note1n"...>[1]</a> 正文...</p></div>
        const fnoteDivRe = new RegExp(
          `(<div\\b[^>]*class\\s*=\\s*["'][^"']*fnote[^"']*["'][^>]*)(>)([\\s\\S]{0,160}?<a\\b[^>]*)\\bid\\s*=\\s*["']${esc}["']`,
          'i'
        );
        if (fnoteDivRe.test(targetCh.innerHtml)) {
          targetCh.innerHtml = targetCh.innerHtml.replace(
            fnoteDivRe,
            (m, divOpen, gt, mid) => `${promoteIdIntoOpenTag(divOpen)}${gt}${mid}`
          );
          continue;
        }
        // 情形 2：<p ...><a id="note1n"...>[1]</a> 正文...</p> 或 <li ...><a id="note1n"...>
        const blockRe = new RegExp(
          `(<(?:p|li|aside|div)\\b[^>]*)(>)(\\s*(?:<span\\b[^>]*>)?\\s*<a\\b[^>]*)\\bid\\s*=\\s*["']${esc}["']`,
          'i'
        );
        if (blockRe.test(targetCh.innerHtml)) {
          targetCh.innerHtml = targetCh.innerHtml.replace(
            blockRe,
            (m, blkOpen, gt, mid) => `${promoteIdIntoOpenTag(blkOpen)}${gt}${mid}`
          );
          continue;
        }
        // 情形 3：id 本身就在 <p>/<div...>/<aside>/<li> 上，直接补 epub:type="footnote"
        const selfRe = new RegExp(
          `(<(?:p|li|aside|div|section)\\b(?![^>]*epub:type)[^>]*\\bid\\s*=\\s*["']${esc}["'][^>]*)(>)`,
          'i'
        );
        targetCh.innerHtml = targetCh.innerHtml.replace(selfRe, '$1 epub:type="footnote"$2');
      }
    }

    const chapters = rawChapters.map((ch, idx) => ({
      id: ch.id,
      href: ch.href,
      title: ch.title,
      xhtml: wrapXhtml(ch.title || meta.title || `Chapter ${idx + 1}`, ch.innerHtml, ch.cssHrefs)
    }));

    onLog(`  [资源提取] ${chapters.length} 章节 · ${images.length + (coverImage ? 1 : 0)} 图片 · ${styles.length} 样式表 · 修复 ${resolvedLinkCount} 处目录/标注链接`);
    return await assembleStandardEpub({
      metadata: {
        title: meta.title || stripBookExt(filename),
        author: meta.author || [],
        publisher: meta.publisher || '',
        language: meta.language || 'zh-CN',
        description: meta.description || '',
        identifier: meta.identifier || ''
      },
      chapters,
      styles,
      images,
      coverImage,
      toc
    });
  } finally {
    if (parser && typeof parser.destroy === 'function') {
      try {
        parser.destroy();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 解码 FB2 字节（自动识别 XML 声明中的 encoding，如 utf-8 / gbk / windows-1251 / utf-16）
 */
function decodeFb2Xml(bytes) {
  // 检查 UTF-16 BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes);
  }
  const headAscii = new TextDecoder('ascii', { fatal: false }).decode(bytes.subarray(0, 256));
  const encMatch = headAscii.match(/encoding\s*=\s*["']([^"']+)["']/i);
  const enc = (encMatch ? encMatch[1] : 'utf-8').toLowerCase();
  try {
    return new TextDecoder(enc).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/**
 * 将 FB2 / FB2.ZIP 转为标准 EPUB 3 ArrayBuffer
 */
async function convertFb2ToEpub(arrayBuffer, isZip, filename, onLog) {
  let xmlBytes = new Uint8Array(arrayBuffer);
  if (isZip) {
    const JSZip = window.JSZip;
    const z = await JSZip.loadAsync(arrayBuffer);
    const fb2EntryName = Object.keys(z.files).find(k => !z.files[k].dir && k.toLowerCase().endsWith('.fb2'));
    if (!fb2EntryName) throw new Error('该 .fb2.zip 压缩包中未找到 .fb2 文件');
    xmlBytes = await z.file(fb2EntryName).async('uint8array');
  }

  const xmlText = decodeFb2Xml(xmlBytes);
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('FB2 XML 解析失败，请检查文件是否损坏');
  }

  const textOf = (root, sel) => root?.querySelector(sel)?.textContent?.trim() || '';
  const titleInfo = doc.querySelector('description > title-info');
  const title = textOf(titleInfo, 'book-title') || stripBookExt(filename);
  const authorNodes = titleInfo ? [...titleInfo.querySelectorAll('author')] : [];
  const authors = authorNodes
    .map(a => [textOf(a, 'first-name'), textOf(a, 'middle-name'), textOf(a, 'last-name')].filter(Boolean).join(' '))
    .filter(Boolean);
  const lang = textOf(titleInfo, 'lang') || 'zh-CN';
  const description = textOf(titleInfo, 'annotation');

  // 1. 提取 <binary> 内嵌图片
  const binaryIdToHref = new Map();
  const images = [];
  let imgIdx = 0;
  for (const binEl of doc.querySelectorAll('binary')) {
    const id = binEl.getAttribute('id');
    if (!id) continue;
    try {
      const bytes = base64ToUint8Array(binEl.textContent || '');
      const [ext, mime] = guessImageExt(binEl.getAttribute('content-type'), bytes);
      imgIdx++;
      const itemId = `fb2_img_${imgIdx}`;
      const href = `Images/${itemId}${ext}`;
      images.push({ id: itemId, href, mime, bytes });
      binaryIdToHref.set(id, href);
      binaryIdToHref.set(`#${id}`, href);
    } catch {
      // skip invalid binary
    }
  }

  // 封面
  let coverImage = null;
  const coverRefEl = titleInfo?.querySelector('coverpage image');
  if (coverRefEl) {
    const rawHref = coverRefEl.getAttribute('l:href') || coverRefEl.getAttribute('xlink:href') || coverRefEl.getAttribute('href') || '';
    const foundHref = binaryIdToHref.get(rawHref) || binaryIdToHref.get(rawHref.replace(/^#/, ''));
    const foundIdx = images.findIndex(im => im.href === foundHref);
    if (foundIdx >= 0) {
      coverImage = images.splice(foundIdx, 1)[0];
      binaryIdToHref.set(rawHref, coverImage.href);
      binaryIdToHref.set(rawHref.replace(/^#/, ''), coverImage.href);
    }
  }

  // 2. 收集脚注 <body name="notes">
  const notesMap = new Map();
  for (const bodyEl of doc.querySelectorAll('body[name="notes"]')) {
    for (const sec of bodyEl.querySelectorAll('section[id]')) {
      const noteId = sec.getAttribute('id');
      const noteText = [...sec.querySelectorAll('p')].map(p => p.textContent.trim()).filter(Boolean).join(' ');
      if (noteId && noteText) notesMap.set(noteId, noteText);
    }
  }

  // 3. 递归转换 FB2 节点为语义 HTML
  function renderNode(node, usedNotes) {
    if (node.nodeType === 3) return escapeXml(node.nodeValue);
    if (node.nodeType !== 1) return '';
    const tag = node.localName.toLowerCase();
    const childrenHtml = () => [...node.childNodes].map(c => renderNode(c, usedNotes)).join('');

    switch (tag) {
      case 'p':
        return `<p>${childrenHtml()}</p>\n`;
      case 'empty-line':
        return '<p class="fb2-blank">&#160;</p>\n';
      case 'emphasis':
        return `<em>${childrenHtml()}</em>`;
      case 'strong':
        return `<strong>${childrenHtml()}</strong>`;
      case 'strikethrough':
        return `<del>${childrenHtml()}</del>`;
      case 'sub':
        return `<sub>${childrenHtml()}</sub>`;
      case 'sup':
        return `<sup>${childrenHtml()}</sup>`;
      case 'code':
        return `<code>${childrenHtml()}</code>`;
      case 'subtitle':
        return `<h3>${childrenHtml()}</h3>\n`;
      case 'epigraph':
      case 'cite':
        return `<blockquote>${childrenHtml()}</blockquote>\n`;
      case 'text-author':
        return `<p class="fb2-author">${childrenHtml()}</p>\n`;
      case 'poem':
        return `<blockquote class="fb2-poem">${childrenHtml()}</blockquote>\n`;
      case 'stanza':
        return `<div class="fb2-stanza">${childrenHtml()}</div>\n`;
      case 'v':
        return `<p class="fb2-verse">${childrenHtml()}</p>\n`;
      case 'image': {
        const ref = node.getAttribute('l:href') || node.getAttribute('xlink:href') || node.getAttribute('href') || '';
        const href = binaryIdToHref.get(ref) || binaryIdToHref.get(ref.replace(/^#/, ''));
        return href ? `<figure><img src="../${escapeXml(href)}" alt=""/></figure>\n` : '';
      }
      case 'a': {
        const ref = node.getAttribute('l:href') || node.getAttribute('xlink:href') || node.getAttribute('href') || '';
        const type = (node.getAttribute('type') || '').toLowerCase();
        if (type === 'note' && ref.startsWith('#')) {
          const nid = ref.slice(1);
          if (notesMap.has(nid)) {
            usedNotes.add(nid);
            return `<a class="duokan-footnote" epub:type="noteref" href="#fn_${escapeXml(nid)}">${childrenHtml()}</a>`;
          }
        }
        return `<span>${childrenHtml()}</span>`;
      }
      case 'title':
        return `<h2>${[...node.querySelectorAll('p')].map(p => escapeXml(p.textContent.trim())).join(' ')}</h2>\n`;
      case 'section':
        return `<section>\n${childrenHtml()}</section>\n`;
      default:
        return childrenHtml();
    }
  }

  // 4. 提取正文 <body> 切分章节
  const mainBody = [...doc.querySelectorAll('FictionBook > body')].find(
    b => (b.getAttribute('name') || '').toLowerCase() !== 'notes'
  ) || doc.querySelector('body');

  if (!mainBody) throw new Error('FB2 文件中未找到正文 <body>');

  const topSections = [...mainBody.children].filter(el => el.localName.toLowerCase() === 'section');
  const sectionNodes = topSections.length > 0 ? topSections : [mainBody];

  const baseCss = `body { line-height: 1.7; }
p { text-indent: 2em; margin: 0.4em 0; }
h1, h2, h3 { text-indent: 0; margin: 1em 0 0.6em; }
blockquote { margin: 0.8em 1.5em; }
.fb2-author { text-align: right; text-indent: 0; }
.fb2-verse { text-indent: 0; margin: 0.15em 0; }
.fb2-stanza { margin: 0.6em 0; }
figure { text-align: center; margin: 1em 0; }
figure img { max-width: 100%; height: auto; }
`;

  const chapters = [];
  const toc = [];

  sectionNodes.forEach((sec, idx) => {
    const usedNotes = new Set();
    const titleEl = [...sec.children].find(c => c.localName.toLowerCase() === 'title');
    const secTitle = titleEl
      ? [...titleEl.querySelectorAll('p')].map(p => p.textContent.trim()).filter(Boolean).join(' ')
      : `第 ${idx + 1} 章`;

    let bodyHtml = '';
    for (const child of sec.childNodes) {
      if (child === titleEl) {
        bodyHtml += `<h1>${escapeXml(secTitle)}</h1>\n`;
      } else {
        bodyHtml += renderNode(child, usedNotes);
      }
    }

    if (usedNotes.size > 0) {
      const fnItems = [...usedNotes]
        .map(nid => `  <li class="duokan-footnote-item" epub:type="footnote" id="fn_${escapeXml(nid)}">${escapeXml(notesMap.get(nid))}</li>`)
        .join('\n');
      bodyHtml += `<ol class="duokan-footnote-content">\n${fnItems}\n</ol>\n`;
    }

    const chId = `ch_${String(idx + 1).padStart(4, '0')}`;
    const chHref = `Text/${chId}.xhtml`;
    chapters.push({
      id: chId,
      href: chHref,
      title: secTitle,
      xhtml: wrapXhtml(secTitle, bodyHtml, ['../Styles/fb2_base.css'])
    });
    toc.push({ label: secTitle, href: chHref });
  });

  onLog(`  [格式解包] FB2 书名「${title}」，共 ${chapters.length} 个章节 · ${images.length + (coverImage ? 1 : 0)} 图片 · ${notesMap.size} 条脚注`);

  return await assembleStandardEpub({
    metadata: { title, author: authors, language: lang, description },
    chapters,
    styles: [{ id: 'fb2_base_css', href: 'Styles/fb2_base.css', css: baseCss }],
    images,
    coverImage,
    toc
  });
}

/**
 * 清理 KEPUB 中 Kobo 专有的 koboSpan 包装标签，还原为标准 EPUB
 */
async function normalizeKepubToEpub(arrayBuffer, onLog) {
  const JSZip = window.JSZip;
  const zip = await JSZip.loadAsync(arrayBuffer);
  let cleanedFiles = 0;
  for (const rel of Object.keys(zip.files)) {
    if (zip.files[rel].dir || !/\.(xhtml|html|htm)$/i.test(rel)) continue;
    let txt = await zip.file(rel).async('string');
    if (txt.includes('koboSpan')) {
      txt = txt.replace(/<span\b[^>]*class\s*=\s*["'][^"']*koboSpan[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi, '$1');
      zip.file(rel, txt);
      cleanedFiles++;
    }
  }
  onLog(`  [KEPUB 清洗] 已移除 ${cleanedFiles} 个章节中的 koboSpan 专有标签`);
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

/**
 * 统一入口：将用户选择的文件（EPUB / KEPUB / AZW3 / MOBI / FB2 / FB2.ZIP）转为标准 EPUB ArrayBuffer
 */
export async function convertToEpubBuffer(file, onLog = () => {}) {
  const fmt = detectFormat(file.name);
  const rawBuf = await file.arrayBuffer();
  if (fmt === 'epub') {
    return rawBuf;
  }
  if (fmt === 'kepub') {
    onLog(`  [前置转换] 检测到 KEPUB 格式，正在清洗 Kobo 专有标记...`);
    return await normalizeKepubToEpub(rawBuf, onLog);
  }
  if (fmt === 'azw3' || fmt === 'mobi') {
    onLog(`  [前置转换] 检测到 ${fmt.toUpperCase()} 格式，正在浏览器内解包转为标准 EPUB 3...`);
    return await convertMobiLikeToEpub(rawBuf, fmt, file.name, onLog);
  }
  if (fmt === 'fb2' || fmt === 'fb2zip') {
    onLog(`  [前置转换] 检测到 FB2 格式，正在浏览器内解析转为标准 EPUB 3...`);
    return await convertFb2ToEpub(rawBuf, fmt === 'fb2zip', file.name, onLog);
  }
  throw new Error(`不支持的文件格式: ${file.name}`);
}
