# -*- coding: utf-8 -*-
import argparse
import base64
import html as html_mod
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import xml.etree.ElementTree as ET
import zipfile
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

GENERIC_FAMILIES = {
    "serif", "sans-serif", "monospace", "cursive", "fantasy",
    "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace",
    "inherit", "initial", "unset", "revert", "auto"
}

MEDIA_TYPES = {
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
}


def get_internal_font_family(font_path):
    """读取字体文件内部真实 Font Family Name（供 KOReader CREngine 精准匹配）"""
    tt = TTFont(font_path, fontNumber=0, lazy=True)
    try:
        name_tbl = tt["name"]
        fam = name_tbl.getBestFamilyName()
        if not fam:
            for rec in name_tbl.names:
                if rec.nameID in (16, 1):
                    try:
                        fam = rec.toUnicode()
                        if fam:
                            break
                    except Exception:
                        pass
        return (fam or os.path.splitext(os.path.basename(font_path))[0]).strip()
    finally:
        tt.close()


def classify_slot(family_name):
    n = family_name.strip()
    if re.match(r"^(times|times new roman|georgia|garamond|ebgaramond|palatino|cambria|baskerville)$", n, re.I):
        return "western_serif"
    if re.search(r"xihei|细黑|light|code|consolas|courier|inconsolata|mying|英黑|dk-xiheiti|dk-code|^xht$|^xh$", n, re.I):
        return "xihei"
    if re.search(r"pingfang|苹方|hiragino|heiti|heiiti|黑体|黑|sans|gothic|雅黑|yahei|lanting|兰亭|fzlth|fzltzh|fzhei|sthei|shanghei|dengxian|等线|hyqh|qihei|^lth$|^hei$|dk-heiti|^h1$|^h1\s|^ht$|^(?:arial|helvetica|verdana|lucida grande|geneva)$", n, re.I):
        return "heiti"
    if re.search(r"fangsong|仿宋|fssong|fzfs|fzfangsong|stfangsong|stfang|dk-fangsong|^fs$", n, re.I):
        return "fangsong"
    if re.search(r"kaiti|楷体|楷|wenkai|标楷|biaukai|\\6a19\\6977\\9ad4|fzkai|fzkt|hykt|stkaiti|stkai|mkai|dk-kaiti|^kai$|^kt$|^ktpy$|^xk$", n, re.I):
        return "kaiti"
    if re.search(r"yuanti|圆体|幼圆|youyuan|yuan|fzyt|hyyt|fzxy|^fzy\d*|^yt$", n, re.I):
        return "yuanti"
    if re.search(r"biaosong|标宋|xiaobiao|fzxbs|fzbs|fzlb|stzhongsong|中宋|隶书|加粗|serifsc-bold|^dbs$|^bs$|^ls$|^xbs$|shusong|书宋|huali|华隶|dk-xiaobiaosong|^h2$|^h2\s|^h3$|^h3\s", n, re.I):
        return "biaosong"
    if re.search(r"songti|宋体|宋|song|mincho|明体|明朝|fzsong|stsong|simsun|nsimsun|dk-songti|dk-serif|華新|华新|^zw$|^zw-|^st$", n, re.I):
        return "songti"
    return "songti"


def resolve_slot_paths(theme, fonts_dir_override=None, base_dir=None):
    base_dir = base_dir or os.path.dirname(os.path.abspath(__file__))
    raw_dir = fonts_dir_override or theme.get("fontsDir", "open-fonts")
    fonts_dir = raw_dir if os.path.isabs(raw_dir) else os.path.normpath(os.path.join(base_dir, raw_dir))
    resolved = {}
    internal_names = {}
    for slot, fname in theme["slots"].items():
        fpath = fname if os.path.isabs(fname) else os.path.join(fonts_dir, fname)
        if not os.path.isfile(fpath):
            # 仿宋缺失时自动回退到方正悠宋简或宋体
            fallback = os.path.join(fonts_dir, theme["slots"].get("songti", ""))
            if os.path.isfile(fallback):
                fpath = fallback
            else:
                continue
        resolved[slot] = fpath
        internal_names[slot] = get_internal_font_family(fpath)
    return resolved, internal_names


def find_opf_relpath(extract_dir):
    container = os.path.join(extract_dir, "META-INF", "container.xml")
    if os.path.isfile(container):
        txt = open(container, "r", encoding="utf-8", errors="ignore").read()
        m = re.search(r'full-path\s*=\s*["\']([^"\']+)["\']', txt, re.I)
        if m:
            return m.group(1).replace("\\", "/")
    for root, _, files in os.walk(extract_dir):
        for f in files:
            if f.lower().endswith(".opf"):
                return os.path.relpath(os.path.join(root, f), extract_dir).replace("\\", "/")
    raise RuntimeError("未找到 EPUB 的 .opf 文件")


def strip_broken_font_faces(css_text, existing_font_basenames, embedded_whitelist):
    """移除失效的 @font-face（如 res:/// 或缺失文件），保留真实内嵌字体并记入白名单"""
    def repl(match):
        block = match.group(0)
        body = match.group(1)
        fam_m = re.search(r'font-family\s*:\s*["\']?([^;"\'\r\n]+)["\']?', body, re.I)
        urls = re.findall(r'url\(\s*["\']?([^"\')]+)["\']?\s*\)', body, re.I)
        has_real = False
        for u in urls:
            clean_u = u.split("?")[0].split("#")[0]
            if re.match(r"^(res:|http:|https:|file:)", clean_u, re.I):
                continue
            base = posixpath.basename(urllib.parse.unquote(clean_u)).lower()
            if base in existing_font_basenames:
                has_real = True
                break
        if has_real:
            if fam_m:
                embedded_whitelist.add(fam_m.group(1).strip())
            return block
        # 失效的 @font-face，安全移除
        return "/* removed broken @font-face */"

    return re.sub(r"@font-face\s*\{([^}]+)\}", repl, css_text, flags=re.I | re.S)


def extract_and_rewrite_families(css_text, embedded_whitelist, used_slots, family_to_slot, rewrite_map=None):
    """扫描 font-family；若传入 rewrite_map（KOReader 模式），则直接前置真实本地字体名"""
    def repl(match):
        prefix = match.group(1)
        raw_val = match.group(2)
        semi = match.group(3)
        has_important = bool(re.search(r"!\s*important\s*$", raw_val, flags=re.I))
        val_clean = re.sub(r"!\s*important\s*$", "", raw_val, flags=re.I)
        val_clean = re.sub(r"&#39;|&apos;", "'", val_clean, flags=re.I)
        val_clean = re.sub(r"&quot;", '"', val_clean, flags=re.I).strip()
        if not val_clean or val_clean.lower() == "none":
            return ""
        items = [x.strip() for x in val_clean.split(",")]
        new_items = []
        for it in items:
            clean = it.strip().strip('"').strip("'").strip()
            if not clean or clean.lower() == "none":
                continue
            if clean.lower() in GENERIC_FAMILIES or clean in embedded_whitelist:
                new_items.append(it)
                continue
            slot = classify_slot(clean)
            if slot == "western_serif":
                used_slots.add("songti")
                family_to_slot[clean] = "western_serif"
                if rewrite_map and "songti" in rewrite_map:
                    new_items.append(it)
                    new_items.append(f'"{rewrite_map["songti"]}"')
                else:
                    new_items.append(it)
            else:
                used_slots.add(slot)
                family_to_slot[clean] = slot
                if rewrite_map and slot in rewrite_map:
                    mapped = f'"{rewrite_map[slot]}"'
                    if mapped not in new_items:
                        new_items.append(mapped)
                    new_items.append(it)
                else:
                    new_items.append(it)
        if not new_items:
            return ""
        suffix = " !important" if has_important else ""
        return prefix + ", ".join(new_items) + suffix + semi

    return re.sub(r"(font-family\s*:\s*)((?:&#\d+;|&[a-z]+;|[^;}{])*)(;?)", repl, css_text, flags=re.I)


def upgrade_duokan_xhtml(html_text, patch_css_rel):
    """升级多看脚注为标准 EPUB3 弹窗脚注，并在 </head> 前挂载补丁 CSS（保留原书全部样式）"""
    # 1. 确保 <html> 带有 epub 命名空间（Kindle/KOReader 弹窗脚注必需）
    if 'xmlns:epub=' not in html_text:
        html_text = re.sub(
            r"(<html\b[^>]*)(>)",
            r'\1 xmlns:epub="http://www.idpf.org/2007/ops"\2',
            html_text,
            count=1,
            flags=re.I,
        )

    # 2. 多看脚注链接 -> 补全 epub:type="noteref"
    html_text = re.sub(
        r'(<a\b[^>]*class\s*=\s*["\'][^"\']*duokan-footnote[^"\']*["\'](?![^>]*epub:type)[^>]*)(>)',
        r'\1 epub:type="noteref"\2',
        html_text,
        flags=re.I,
    )

    # 3. 多看脚注条目 -> 补全 epub:type="footnote"
    html_text = re.sub(
        r'(<li\b[^>]*class\s*=\s*["\'][^"\']*duokan-footnote-item[^"\']*["\'](?![^>]*epub:type)[^>]*)(>)',
        r'\1 epub:type="footnote"\2',
        html_text,
        flags=re.I,
    )

    # 3b. 兼容 AZW3/常见精排 <div class="fnote"><p><a id="note1n">[1]</a> 正文...</p></div>，提升 id 防 Kindle 弹窗无正文
    def _promote_fnote(m):
        div_open, gt, mid, fid = m.group(1), m.group(2), m.group(3), m.group(4)
        if not re.search(r'\bid\s*=', div_open, flags=re.I):
            div_open += f' id="{fid}"'
        if 'epub:type' not in div_open.lower():
            div_open += ' epub:type="footnote"'
        return f"{div_open}{gt}{mid}"

    html_text = re.sub(
        r'(<div\b[^>]*class\s*=\s*["\'][^"\']*fnote[^"\']*["\'][^>]*)(>)([\s\S]{0,160}?<a\b[^>]*)\bid\s*=\s*["\']([^"\']+)["\']',
        _promote_fnote,
        html_text,
        flags=re.I,
    )

    # 4. 在 </head> 末尾追加补丁 CSS（不覆盖原书 CSS）
    link_tag = f'  <link rel="stylesheet" type="text/css" href="{patch_css_rel}" />\n'
    if patch_css_rel not in html_text:
        if re.search(r"</head>", html_text, re.I):
            html_text = re.sub(r"(</head>)", link_tag + r"\1", html_text, count=1, flags=re.I)
    return html_text


def fix_opf(opf_text, add_manifest_items, has_cjk):
    """修复中文语言标记（开启 Kindle 标点挤压），并把新增 CSS/子集字体注册到 manifest"""
    if has_cjk:
        if re.search(r"<dc:language[^>]*>[^<]*</dc:language>", opf_text, re.I):
            opf_text = re.sub(
                r"<dc:language([^>]*)>[^<]*</dc:language>",
                r"<dc:language\1>zh-CN</dc:language>",
                opf_text,
                count=1,
                flags=re.I,
            )
        else:
            opf_text = re.sub(
                r"(</metadata>)",
                "  <dc:language>zh-CN</dc:language>\n\\1",
                opf_text,
                count=1,
                flags=re.I,
            )

    if add_manifest_items:
        entries = []
        for item_id, href, media_type in add_manifest_items:
            if f'href="{href}"' not in opf_text:
                entries.append(f'    <item id="{item_id}" href="{href}" media-type="{media_type}"/>')
        if entries:
            block = "\n".join(entries) + "\n"
            opf_text = re.sub(r"(</manifest>)", block + r"\1", opf_text, count=1, flags=re.I)
    return opf_text


def subset_font_to_file(src_path, dst_path, chars_text):
    """按本书实际用到的字符精准子集化字体（保留竖排/字距/标点挤压 OpenType 特性）"""
    font = TTFont(src_path, fontNumber=0)
    try:
        opts = Options()
        opts.layout_features = ["*"]
        opts.name_IDs = ["*"]
        opts.notdef_outline = True
        subsetter = Subsetter(options=opts)
        subsetter.populate(text=chars_text)
        subsetter.subset(font)
        font.save(dst_path)
    finally:
        font.close()


def pack_epub(src_dir, out_epub):
    """严格遵循 EPUB3 / Send to Kindle 规范打包：mimetype 首位且无压缩"""
    os.makedirs(os.path.dirname(os.path.abspath(out_epub)), exist_ok=True)
    with zipfile.ZipFile(out_epub, "w") as zout:
        zout.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        for root, _, files in os.walk(src_dir):
            for fname in sorted(files):
                full = os.path.join(root, fname)
                rel = os.path.relpath(full, src_dir).replace("\\", "/")
                if rel == "mimetype":
                    continue
                zout.write(full, rel, compress_type=zipfile.ZIP_DEFLATED)


def build_target(epub_path, out_epub, target_mode, slot_paths, internal_names):
    """target_mode: 'koreader' 或 'kindle'"""
    with tempfile.TemporaryDirectory(prefix="dk_epub_") as work_dir:
        with zipfile.ZipFile(epub_path, "r") as zin:
            zin.extractall(work_dir)

        opf_rel = find_opf_relpath(work_dir)
        opf_full = os.path.join(work_dir, opf_rel)
        opf_dir_rel = posixpath.dirname(opf_rel)
        opf_dir_full = os.path.dirname(opf_full)

        # 1. 统计书内真实存在的字体文件
        existing_fonts = set()
        for root, _, files in os.walk(work_dir):
            for f in files:
                if f.lower().endswith((".ttf", ".otf", ".woff", ".woff2")):
                    existing_fonts.add(f.lower())

        embedded_whitelist = set()
        used_slots = {"songti"}  # 正文槽默认启用
        family_to_slot = {}
        all_chars = set(
            "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
            " \t\r\n.,;:!?\"'()[]{}<>/-_=+*&^%$#@~`|"
            "，。、；：？！“”‘’（）《》【】—…·～·"
        )
        has_cjk = False

        # 2. 第一遍：清洗 CSS 失效 @font-face，识别内嵌白名单与外部字体
        rewrite_map = internal_names if target_mode == "koreader" else None
        has_blockquote = False
        has_caption = False
        has_footnote = False

        for root, _, files in os.walk(work_dir):
            for f in files:
                full = os.path.join(root, f)
                low = f.lower()
                if low.endswith(".css"):
                    txt = open(full, "r", encoding="utf-8", errors="ignore").read()
                    txt = strip_broken_font_faces(txt, existing_fonts, embedded_whitelist)
                    txt = extract_and_rewrite_families(txt, embedded_whitelist, used_slots, family_to_slot, rewrite_map)
                    open(full, "w", encoding="utf-8").write(txt)
                elif low.endswith((".xhtml", ".html", ".htm")):
                    txt = open(full, "r", encoding="utf-8", errors="ignore").read()
                    if not has_cjk and re.search(r"[\u4e00-\u9fff]", txt):
                        has_cjk = True
                    if not has_blockquote and re.search(r"<blockquote\b", txt, re.I):
                        has_blockquote = True
                    if not has_caption and re.search(r"<figcaption\b|duokan-image-(?:main|sub)title", txt, re.I):
                        has_caption = True
                    if not has_footnote and re.search(r'epub:type\s*=\s*["\'](?:footnote|rearnote|endnote)["\']|duokan-footnote-content|class\s*=\s*["\'][^"\']*(?:fnote|zhusi|zhushi)[^"\']*["\']', txt, re.I):
                        has_footnote = True
                    if target_mode == "kindle":
                        plain = re.sub(r"<[^>]+>", "", txt)
                        all_chars.update(plain)
                    changed = False
                    # 处理内联 <style>
                    if "<style" in txt.lower():
                        def style_repl(m):
                            s = strip_broken_font_faces(m.group(2), existing_fonts, embedded_whitelist)
                            s = extract_and_rewrite_families(s, embedded_whitelist, used_slots, family_to_slot, rewrite_map)
                            return m.group(1) + s + m.group(3)
                        new_txt = re.sub(r"(<style\b[^>]*>)(.*?)(</style>)", style_repl, txt, flags=re.I | re.S)
                        if new_txt != txt:
                            txt = new_txt
                            changed = True
                    # 处理行内 style="font-family:..."
                    if "font-family" in txt.lower():
                        new_txt = extract_and_rewrite_families(txt, embedded_whitelist, used_slots, family_to_slot, rewrite_map)
                        if new_txt != txt:
                            txt = new_txt
                            changed = True
                    if changed:
                        open(full, "w", encoding="utf-8").write(txt)

        # 按需启用语义角色槽位（仅在书内实际存在引用/图注/脚注时才嵌入，避免无用字体导致体积膨胀）
        if has_blockquote and "kaiti" in slot_paths:
            used_slots.add("kaiti")
        if (has_caption or has_footnote) and "fangsong" in slot_paths:
            used_slots.add("fangsong")

        # 3. 生成补丁 CSS（及 Kindle 模式的子集字体）
        patch_css_opf_rel = "dk_duokan_patch.css"
        patch_css_full = os.path.join(opf_dir_full, patch_css_opf_rel)
        manifest_adds = [("dk_duokan_patch_css", patch_css_opf_rel, "text/css")]

        css_lines = [
            "/* Duokan Fidelity Patch (Additive Only) */",
            '@namespace epub "http://www.idpf.org/2007/ops";',
        ]

        def format_font_stack(names, fallback_generic="serif"):
            uniq = []
            for n in names:
                if n and n not in uniq:
                    uniq.append(n)
            return ", ".join([f'"{n}"' for n in uniq] + [fallback_generic])

        if target_mode == "koreader":
            # KOReader 模式：直接指向 Kobo 设备 .adds/koreader/fonts/ 里的真实字体名
            song_f = internal_names.get("songti", "serif")
            kai_f = internal_names.get("kaiti", song_f)
            fang_f = internal_names.get("fangsong", song_f)
            fb_f = internal_names.get("fallbackCJK", song_f)

            song_base = re.sub(r"\s+Medium$", "", song_f, flags=re.I)
            kai_base = re.sub(r"\s+Medium$", "", kai_f, flags=re.I)
            css_lines.append(f'body {{ font-family: {format_font_stack([song_f, song_base, fb_f])}; }}')
            css_lines.append(f'blockquote {{ font-family: {format_font_stack([kai_f, kai_base, song_f])}; }}')
            css_lines.append(f'figcaption, .duokan-image-maintitle, .duokan-image-subtitle {{ font-family: {format_font_stack([fang_f, song_f])}; font-size: 0.88em; }}')
            css_lines.append(f'ol.duokan-footnote-content, aside[epub|type="footnote"], div[epub|type="footnote"], p[epub|type="footnote"] {{ font-family: {format_font_stack([fang_f, song_f])}; font-size: 0.88em; }}')
        else:
            # Kindle STK 模式：按本书实际字符精准子集化并嵌入命中的多看字体
            fonts_sub_dir = os.path.join(opf_dir_full, "dk_fonts")
            os.makedirs(fonts_sub_dir, exist_ok=True)
            chars_str = "".join(all_chars)
            slot_embedded_rel = {}
            total_kb = 0.0

            for slot in sorted(used_slots):
                if slot not in slot_paths:
                    continue
                src_font = slot_paths[slot]
                ext = os.path.splitext(src_font)[1].lower()
                if ext not in (".ttf", ".otf"):
                    ext = ".ttf"
                out_fname = f"dk_{slot}{ext}"
                out_fpath = os.path.join(fonts_sub_dir, out_fname)
                subset_font_to_file(src_font, out_fpath, chars_str)
                kb = os.path.getsize(out_fpath) / 1024.0
                total_kb += kb
                rel_from_opf = f"dk_fonts/{out_fname}"
                slot_embedded_rel[slot] = (rel_from_opf, "truetype" if ext == ".ttf" else "opentype")
                manifest_adds.append((f"dk_font_{slot}", rel_from_opf, MEDIA_TYPES.get(ext, "font/ttf")))
                print(f"  [子集字体] {slot} ({os.path.basename(src_font)}) -> {kb:.1f} KB")

            print(f"  [子集总计] {total_kb / 1024.0:.2f} MB")

            # 定义多看语义槽位 @font-face
            for slot, (rel_p, fmt) in slot_embedded_rel.items():
                css_lines.append(f'@font-face {{ font-family: "DK-SLOT-{slot.upper()}"; src: url("{rel_p}") format("{fmt}"); }}')

            # 为书内每个外部字体名绑定对应槽位的子集字体
            for fam, slot in sorted(family_to_slot.items()):
                if fam in embedded_whitelist:
                    continue
                target_slot = "songti" if slot == "western_serif" else slot
                if target_slot in slot_embedded_rel:
                    rel_p, fmt = slot_embedded_rel[target_slot]
                    css_lines.append(f'@font-face {{ font-family: "{fam}"; src: url("{rel_p}") format("{fmt}"); }}')

            kai_stack = '"DK-SLOT-KAITI", "DK-SLOT-SONGTI", serif' if "kaiti" in slot_embedded_rel else '"DK-SLOT-SONGTI", serif'
            fang_stack = '"DK-SLOT-FANGSONG", "DK-SLOT-SONGTI", serif' if "fangsong" in slot_embedded_rel else '"DK-SLOT-SONGTI", serif'

            css_lines.append('body { font-family: "DK-SLOT-SONGTI", serif; }')
            css_lines.append(f'blockquote {{ font-family: {kai_stack}; }}')
            css_lines.append(f'figcaption, .duokan-image-maintitle, .duokan-image-subtitle {{ font-family: {fang_stack}; font-size: 0.88em; }}')
            css_lines.append(f'ol.duokan-footnote-content, aside[epub|type="footnote"], div[epub|type="footnote"], p[epub|type="footnote"] {{ font-family: {fang_stack}; font-size: 0.88em; }}')

        # 通用多看图文防拆页、分页、链接与下划线样式修复（不破坏原书精排布局）
        css_lines.append("body { page-break-before: auto; break-before: auto; }")
        css_lines.append("img, svg { max-width: 100%; height: auto; }")
        css_lines.append(".duokan-image-single, figure { page-break-inside: avoid; break-inside: avoid; }")
        css_lines.append("h1, h2, h3, h4 { page-break-after: avoid; break-after: avoid; }")
        css_lines.append("a[href] { color: inherit; text-decoration: underline; text-underline-offset: 2px; }")
        css_lines.append('nav[epub|type="toc"] a[href] { text-decoration: none; }')
        css_lines.append('a.duokan-footnote, a[epub|type="noteref"] { text-decoration: underline !important; vertical-align: super; font-size: 0.78em; line-height: 1; }')
        css_lines.append('sup a.duokan-footnote, sup a[epub|type="noteref"], .math-super a[epub|type="noteref"] { vertical-align: baseline; font-size: 1em; }')
        css_lines.append("u, ins { text-decoration-thickness: 1px; text-underline-offset: 0.15em; }")
        open(patch_css_full, "w", encoding="utf-8").write("\n".join(css_lines) + "\n")

        # 4. 升级全部 XHTML（弹窗脚注 + 挂载补丁 CSS）
        for root, _, files in os.walk(work_dir):
            for f in files:
                if f.lower().endswith((".xhtml", ".html", ".htm")):
                    full = os.path.join(root, f)
                    rel_to_patch = os.path.relpath(patch_css_full, root).replace("\\", "/")
                    txt = open(full, "r", encoding="utf-8", errors="ignore").read()
                    txt = upgrade_duokan_xhtml(txt, rel_to_patch)
                    open(full, "w", encoding="utf-8").write(txt)

        # 5. 更新 OPF（zh-CN + manifest）
        opf_txt = open(opf_full, "r", encoding="utf-8", errors="ignore").read()
        opf_txt = fix_opf(opf_txt, manifest_adds, has_cjk)
        open(opf_full, "w", encoding="utf-8").write(opf_txt)

        # 6. 规范打包输出
        pack_epub(work_dir, out_epub)

        if embedded_whitelist:
            print(f"  [保留原书内嵌字体] {', '.join(sorted(embedded_whitelist))}")
        if family_to_slot:
            mapped_summary = ", ".join(f"{k}->{v}" for k, v in sorted(family_to_slot.items()))
            print(f"  [多看智能归槽] {mapped_summary}")


def strip_book_ext(path):
    name = os.path.basename(path)
    name = re.sub(r"\.(kepub\.epub|fb2\.zip)$", "", name, flags=re.I)
    name = re.sub(r"\.(epub|kepub|azw3|kf8|mobi|azw|prc|fb2)$", "", name, flags=re.I)
    return name


def _convert_fb2_to_epub(fb2_path, out_epub):
    """纯 Python 将 FB2 / FB2.ZIP 转为标准 EPUB 3"""
    if fb2_path.lower().endswith(".fb2.zip"):
        with zipfile.ZipFile(fb2_path, "r") as zf:
            fb2_names = [n for n in zf.namelist() if n.lower().endswith(".fb2")]
            if not fb2_names:
                raise RuntimeError("该 .fb2.zip 中未找到 .fb2 文件")
            raw_bytes = zf.read(fb2_names[0])
    else:
        raw_bytes = open(fb2_path, "rb").read()

    root = ET.fromstring(raw_bytes)
    ns_strip = lambda t: t.split("}", 1)[-1].lower() if "}" in t else t.lower()

    title = strip_book_ext(fb2_path)
    lang = "zh-CN"
    for el in root.iter():
        tag = ns_strip(el.tag)
        if tag == "book-title" and el.text and el.text.strip():
            title = el.text.strip()
        elif tag == "lang" and el.text and el.text.strip():
            lang = el.text.strip()

    images = {}
    for el in root.iter():
        if ns_strip(el.tag) == "binary" and el.attrib.get("id") and el.text:
            bid = el.attrib["id"]
            ctype = el.attrib.get("content-type", "image/jpeg").lower()
            ext = ".png" if "png" in ctype else (".gif" if "gif" in ctype else ".jpg")
            images[bid] = (f"Images/{bid}{ext}", ctype, base64.b64decode("".join(el.text.split())))

    bodies = [el for el in list(root) if ns_strip(el.tag) == "body"]
    main_body = next((b for b in bodies if b.attrib.get("name", "").lower() != "notes"), bodies[0] if bodies else None)
    if main_body is None:
        raise RuntimeError("FB2 文件中未找到正文 <body>")

    sections = [c for c in list(main_body) if ns_strip(c.tag) == "section"] or [main_body]

    with tempfile.TemporaryDirectory(prefix="dk_fb2_") as td:
        oebps = os.path.join(td, "OEBPS")
        os.makedirs(os.path.join(oebps, "Text"), exist_ok=True)
        os.makedirs(os.path.join(oebps, "Images"), exist_ok=True)
        os.makedirs(os.path.join(td, "META-INF"), exist_ok=True)

        open(os.path.join(td, "META-INF", "container.xml"), "w", encoding="utf-8").write(
            '<?xml version="1.0" encoding="utf-8"?><container version="1.0" '
            'xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
            '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
            '</rootfiles></container>'
        )

        manifest_items = []
        spine_items = []
        nav_items = []

        for idx, (bid, (href, mime, data)) in enumerate(images.items(), 1):
            open(os.path.join(oebps, href), "wb").write(data)
            manifest_items.append(f'    <item id="img_{idx}" href="{html_mod.escape(href)}" media-type="{mime}"/>')

        for idx, sec in enumerate(sections, 1):
            sec_title = f"第 {idx} 章"
            paras = []
            for el in sec.iter():
                tag = ns_strip(el.tag)
                txt = "".join(el.itertext()).strip()
                if tag == "title" and txt:
                    sec_title = txt
                    paras.append(f"<h1>{html_mod.escape(txt)}</h1>")
                elif tag == "p" and txt:
                    paras.append(f"<p>{html_mod.escape(txt)}</p>")
            ch_id = f"ch_{idx:04d}"
            ch_href = f"Text/{ch_id}.xhtml"
            xhtml = (
                '<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html>'
                '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">'
                f'<head><meta charset="utf-8"/><title>{html_mod.escape(sec_title)}</title></head>'
                f'<body>\n' + "\n".join(paras) + "\n</body></html>"
            )
            open(os.path.join(oebps, ch_href), "w", encoding="utf-8").write(xhtml)
            manifest_items.append(f'    <item id="{ch_id}" href="{ch_href}" media-type="application/xhtml+xml"/>')
            spine_items.append(f'    <itemref idref="{ch_id}"/>')
            nav_items.append(f'      <li><a href="{ch_href}">{html_mod.escape(sec_title)}</a></li>')

        nav_xhtml = (
            '<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html>'
            '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">'
            '<head><meta charset="utf-8"/><title>目录</title></head><body>'
            '<nav epub:type="toc" id="toc"><h1>目录</h1><ol>\n' + "\n".join(nav_items) + '\n</ol></nav></body></html>'
        )
        open(os.path.join(oebps, "nav.xhtml"), "w", encoding="utf-8").write(nav_xhtml)
        manifest_items.append('    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>')

        opf = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">'
            '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
            f'<dc:identifier id="bookid">urn:uuid:dk-fb2-{idx}</dc:identifier>'
            f'<dc:title>{html_mod.escape(title)}</dc:title>'
            f'<dc:language>{html_mod.escape(lang)}</dc:language>'
            '</metadata><manifest>\n' + "\n".join(manifest_items) +
            '\n  </manifest><spine>\n' + "\n".join(spine_items) + '\n  </spine></package>'
        )
        open(os.path.join(oebps, "content.opf"), "w", encoding="utf-8").write(opf)
        pack_epub(td, out_epub)


def prepare_epub_input(input_path, tmp_dir):
    """将 KEPUB / FB2 / AZW3 / MOBI 预处理为标准 EPUB 路径"""
    low = input_path.lower()
    if low.endswith(".kepub.epub") or low.endswith(".kepub"):
        print("  [前置转换] 检测到 KEPUB，清洗 koboSpan 专有标签...")
        out_epub = os.path.join(tmp_dir, "normalized.epub")
        with tempfile.TemporaryDirectory(prefix="dk_kepub_") as td:
            with zipfile.ZipFile(input_path, "r") as zin:
                zin.extractall(td)
            for root, _, files in os.walk(td):
                for fn in files:
                    if fn.lower().endswith((".xhtml", ".html", ".htm")):
                        fp = os.path.join(root, fn)
                        txt = open(fp, "r", encoding="utf-8", errors="ignore").read()
                        if "koboSpan" in txt:
                            txt = re.sub(r'<span\b[^>]*class\s*=\s*["\'][^"\']*koboSpan[^"\']*["\'][^>]*>(.*?)</span>', r"\1", txt, flags=re.I | re.S)
                            open(fp, "w", encoding="utf-8").write(txt)
            pack_epub(td, out_epub)
        return out_epub
    if low.endswith(".epub"):
        return input_path
    if low.endswith(".fb2") or low.endswith(".fb2.zip"):
        print("  [前置转换] 检测到 FB2，转换为标准 EPUB 3...")
        out_epub = os.path.join(tmp_dir, "converted_fb2.epub")
        _convert_fb2_to_epub(input_path, out_epub)
        return out_epub
    if low.endswith((".azw3", ".kf8", ".mobi", ".azw", ".prc")):
        ebook_conv = shutil.which("ebook-convert")
        if not ebook_conv:
            raise RuntimeError("桌面版转换 AZW3/MOBI 需安装 Calibre（含 ebook-convert），或直接使用在线版 https://duopub.pages.dev/")
        print(f"  [前置转换] 调用 Calibre ebook-convert 转换 {os.path.basename(input_path)} -> EPUB...")
        out_epub = os.path.join(tmp_dir, "converted_kindle.epub")
        subprocess.run([ebook_conv, input_path, out_epub], check=True)
        return out_epub
    raise RuntimeError(f"不支持的文件格式: {input_path}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--outdir", default="")
    parser.add_argument("--fonts-dir", default="")
    parser.add_argument("--kindle", action="store_true")
    parser.add_argument("--koreader", action="store_true")
    args = parser.parse_args()

    script_dir = os.path.dirname(os.path.abspath(__file__))
    theme = json.load(open(os.path.join(script_dir, "duokan-theme.json"), "r", encoding="utf-8"))
    slot_paths, internal_names = resolve_slot_paths(theme, args.fonts_dir or None, base_dir=script_dir)

    print("已加载多看字体槽位（KOReader 真实内部字体名）:")
    for s, fam in internal_names.items():
        print(f"  · {s:10s} -> {fam} ({os.path.basename(slot_paths[s])})")

    base_name = strip_book_ext(args.input)
    out_dir = args.outdir or os.path.dirname(os.path.abspath(args.input))

    with tempfile.TemporaryDirectory(prefix="dk_prep_") as prep_dir:
        epub_input = prepare_epub_input(args.input, prep_dir)

        if args.koreader:
            out_ko = os.path.join(out_dir, f"{base_name}_KOReader.epub")
            print(f"\n>>> 生成 KOReader 专用 EPUB -> {out_ko}")
            build_target(epub_input, out_ko, "koreader", slot_paths, internal_names)
            print(f"[完成] {os.path.getsize(out_ko) / 1024 / 1024:.2f} MB")

        if args.kindle:
            out_kd = os.path.join(out_dir, f"{base_name}_KindleSTK.epub")
            print(f"\n>>> 生成 Kindle (Send to Kindle) 专用 EPUB -> {out_kd}")
            build_target(epub_input, out_kd, "kindle", slot_paths, internal_names)
            print(f"[完成] {os.path.getsize(out_kd) / 1024 / 1024:.2f} MB")


if __name__ == "__main__":
    main()