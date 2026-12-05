# -*- coding: utf-8 -*-
import argparse
import json
import os
import posixpath
import re
import shutil
import sys
import tempfile
import urllib.parse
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
    if re.match(r"^(times|times new roman|georgia|garamond|palatino|cambria|baskerville)$", n, re.I):
        return "western_serif"
    if re.search(r"xihei|细黑|light|code|consolas|courier|mying|英黑|dk-xiheiti|dk-code", n, re.I):
        return "xihei"
    if re.search(r"pingfang|苹方|hiragino|heiti|黑体|黑|sans|雅黑|yahei|lanting|兰亭|dk-heiti|^h1$|^h1\s|^ht$", n, re.I):
        return "heiti"
    if re.search(r"fangsong|仿宋|dk-fangsong|^fs$", n, re.I):
        return "fangsong"
    if re.search(r"kaiti|楷体|楷|wenkai|标楷|dk-kaiti|^kt$|^ktpy$", n, re.I):
        return "kaiti"
    if re.search(r"yuanti|圆体|幼圆|youyuan|yuan|^yt$", n, re.I):
        return "yuanti"
    if re.search(r"biaosong|标宋|shusong|书宋|huali|华隶|dk-xiaobiaosong|^h2$|^h2\s|^h3$|^h3\s", n, re.I):
        return "biaosong"
    if re.search(r"songti|宋体|宋|song|mincho|明体|明朝|dk-songti|dk-serif|華新|华新|^zw$|^zw-|^st$", n, re.I):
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
        items = [x.strip() for x in raw_val.split(",")]
        new_items = []
        for it in items:
            clean = it.strip().strip('"').strip("'").strip()
            if not clean:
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
        return prefix + ", ".join(new_items)

    return re.sub(r"(font-family\s*:\s*)([^;}{]+)", repl, css_text, flags=re.I)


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
                    plain = re.sub(r"<[^>]+>", "", txt)
                    if re.search(r"[\u4e00-\u9fff]", plain):
                        has_cjk = True
                    all_chars.update(plain)
                    # 处理内联 <style>
                    def style_repl(m):
                        s = strip_broken_font_faces(m.group(2), existing_fonts, embedded_whitelist)
                        s = extract_and_rewrite_families(s, embedded_whitelist, used_slots, family_to_slot, rewrite_map)
                        return m.group(1) + s + m.group(3)
                    txt = re.sub(r"(<style\b[^>]*>)(.*?)(</style>)", style_repl, txt, flags=re.I | re.S)
                    # 处理行内 style="font-family:..."
                    txt = extract_and_rewrite_families(txt, embedded_whitelist, used_slots, family_to_slot, rewrite_map)
                    open(full, "w", encoding="utf-8").write(txt)

        # 语义角色默认可能用到的槽位
        for s in ("heiti", "biaosong", "kaiti", "fangsong"):
            if s in slot_paths:
                used_slots.add(s)

        # 3. 生成补丁 CSS（及 Kindle 模式的子集字体）
        patch_css_opf_rel = "dk_duokan_patch.css"
        patch_css_full = os.path.join(opf_dir_full, patch_css_opf_rel)
        manifest_adds = [("dk_duokan_patch_css", patch_css_opf_rel, "text/css")]

        css_lines = ["/* Duokan Fidelity Patch (Additive Only) */"]

        if target_mode == "koreader":
            # KOReader 模式：直接指向 Kobo 设备 .adds/koreader/fonts/ 里的真实字体名
            song_f = internal_names.get("songti", "serif")
            heiti_f = internal_names.get("heiti", song_f)
            biao_f = internal_names.get("biaosong", song_f)
            kai_f = internal_names.get("kaiti", song_f)
            fang_f = internal_names.get("fangsong", song_f)
            fb_f = internal_names.get("fallbackCJK", song_f)

            css_lines.append(f'body {{ font-family: "{song_f}", "{fb_f}", serif; }}')
            css_lines.append(f'blockquote {{ font-family: "{kai_f}", "{song_f}", serif; }}')
            css_lines.append(f'figcaption, .duokan-image-maintitle, .duokan-image-subtitle {{ font-family: "{fang_f}", "{heiti_f}", serif; font-size: 0.88em; }}')
            css_lines.append(f'ol.duokan-footnote-content, aside[epub|type="footnote"] {{ font-family: "{fang_f}", "{song_f}", serif; font-size: 0.88em; }}')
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

            css_lines.append('body { font-family: "DK-SLOT-SONGTI", serif; }')
            css_lines.append('blockquote { font-family: "DK-SLOT-KAITI", "DK-SLOT-SONGTI", serif; }')
            css_lines.append('figcaption, .duokan-image-maintitle, .duokan-image-subtitle { font-family: "DK-SLOT-FANGSONG", "DK-SLOT-SONGTI", serif; font-size: 0.88em; }')
            css_lines.append('ol.duokan-footnote-content, aside[epub|type="footnote"] { font-family: "DK-SLOT-FANGSONG", "DK-SLOT-SONGTI", serif; font-size: 0.88em; }')

        # 通用多看图文防拆页保护（不破坏原书布局）
        css_lines.append(".duokan-image-single, figure { page-break-inside: avoid; break-inside: avoid; }")
        css_lines.append("h1, h2, h3, h4 { page-break-after: avoid; break-after: avoid; }")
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

    base_name = os.path.splitext(os.path.basename(args.input))[0]
    out_dir = args.outdir or os.path.dirname(os.path.abspath(args.input))

    if args.koreader:
        out_ko = os.path.join(out_dir, f"{base_name}_KOReader.epub")
        print(f"\n>>> 生成 KOReader 专用 EPUB -> {out_ko}")
        build_target(args.input, out_ko, "koreader", slot_paths, internal_names)
        print(f"[完成] {os.path.getsize(out_ko) / 1024 / 1024:.2f} MB")

    if args.kindle:
        out_kd = os.path.join(out_dir, f"{base_name}_KindleSTK.epub")
        print(f"\n>>> 生成 Kindle (Send to Kindle) 专用 EPUB -> {out_kd}")
        build_target(args.input, out_kd, "kindle", slot_paths, internal_names)
        print(f"[完成] {os.path.getsize(out_kd) / 1024 / 1024:.2f} MB")


if __name__ == "__main__":
    main()