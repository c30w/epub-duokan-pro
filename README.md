# epub-duokan-pro (DuoPub / DuokanEpubPro)

多看精排电子书双端编译器：将多看（Duokan）或中文精排电子书一键编译为 **Kindle (Send to Kindle)** 专用 EPUB 与 **Kobo / KOReader** 专用 EPUB，自动修复失效字体、断链与弹窗脚注，完整保留原书精排语义与墨水屏阅读质感。

- **在线体验（纯浏览器本地运行，零上传）**：https://duopub.pages.dev/
- **最新版本发布（Windows 便携版下载）**：https://github.com/c30w/epub-duokan-pro/releases

---

## 功能特性

- **双端精准输出**
  - **Kindle (`*_KindleSTK.epub`)**：基于正文实际出现的字符对开源中文字体进行精准子集化（Subset）后**按需内嵌**（仅嵌入书内实际用到的语义槽位，纯小说体积极致精简）；全面兼容亚马逊 Send to Kindle，自动升级多看脚注与 AZW3 尾注为标准 EPUB 3 弹窗脚注，并补全 `zh-CN` 语言标记以开启中文标点挤压。
  - **Kobo / KOReader (`*_KOReader.epub`)**：自动读取字体文件内部真实 Family Name，改写 CSS 直接调用设备本机字库，零体积膨胀、极速出片。
- **多格式一站式转换**
  - **在线网页版 DuoPub**：支持直接拖入 `.epub` / `.kepub` / `.kepub.epub` / `.azw3` / `.kf8` / `.mobi` / `.azw` / `.prc` / `.fb2` / `.fb2.zip`，非 EPUB 格式在浏览器本地自动解包转为标准 EPUB 3 后再进行双端编译。
  - **桌面端（Windows GUI & Python CLI）**：支持 `.epub` / `.kepub` / `.fb2` / `.fb2.zip`（安装 Calibre `ebook-convert` 后亦支持 `.azw3` / `.mobi`）。
- **深度精排与容错修复（经大量多看/社科/大部头书库回归复测）**
  - **智能字体归槽与白名单保护**：自动保护原书真实内嵌字体；将多看私有字体及常见中文字体名/缩写（如 `DK-SONGTI`、`fzlth`、`STHei`、`STKai`、`MKai`、`BiauKai`、`FZXY`、`dbs`、`xh`、`xht`、`TBGothic` 等）按语义精准归入 8 个槽位；兼容行内样式 HTML 实体引号并自动清理空 `font-family` 声明；支持西文衬线体中英分流。
  - **AZW3 / MOBI 链接、脚注与 XHTML 严格合规修复**：支持同章与跨章成对脚注精准配对（纠偏 KF8 中文 UTF-8 字节偏移漂移）、单次线性扫描高效提升脚注容器、防短注脚跨容器覆盖、排除目录页与回跳链接误标、自动提取 CSS 内嵌 `blob:` 背景图、终极断链自愈（0 断链）；自动规范 MOBI6 未自闭合空标签、清理 `<mbp:pagebreak>` 与残留 `kindle:` `<link>`、将 HTML 命名实体转为合法 XML 数值实体并转义裸 `&`，内置上游 `mobi-parser` 循环引用与空指针防崩溃补丁。
  - **CSS 规范化与防双重上标**：自动注入 `@namespace epub "http://www.idpf.org/2007/ops";`，双端统一覆盖 `aside/div/p[epub|type="footnote"]`，防止 `<sup>` 内嵌 `noteref` 二次缩小漂移，并优化大部头电子书编译速度。
- **专为墨水屏优化的开源字库**
  - 仓库内置 7 款 **100% SIL Open Font License 1.1** 开源中文字体（位于 `open-fonts/`），采用专为 E-Ink 墨水屏调优的适中字重（思源宋体 Medium/Bold、霞鹜文楷 Medium、思源黑体 Medium/Regular、朱雀仿宋、jf open 粉圆），清晰锐利、无商业版权风险。

---

## 目录结构

```text
epub-duokan-pro/
├── DuokanEpubPro.exe          # Windows GUI 启动程序（.NET Framework 4.0）
├── DuokanEpubPro.cs           # Windows GUI 源码（WinForms）
├── duokan_epub_compiler.py    # 核心编译与字体子集化引擎（Python）
├── duokan-theme.json          # 字体目录与 8 槽位映射配置
├── deploy-open-fonts.ps1      # 开源字体一键下载/更新与重编译脚本
├── LICENSE                    # MIT 开源许可证
├── wrangler.jsonc             # Cloudflare Workers Static Assets 配置
├── web/                       # 纯浏览器端在线转换 Web 应用（HarfBuzz WASM + JSZip）
│   ├── public/                # 前端源码与静态资源（converters.js / compiler.js / subsetter.js）
│   ├── build.mjs              # 组装 public + vendor（含 mobi-parser 防崩溃补丁）+ open-fonts 到 web/dist
│   └── package.json
└── open-fonts/                # 内置 SIL OFL 1.1 开源中文字体（墨水屏字重）
    ├── SourceHanSerifCN-Medium.otf
    ├── SourceHanSerifCN-Bold.otf
    ├── SourceHanSansCN-Medium.otf
    ├── SourceHanSansCN-Regular.otf
    ├── LXGWWenKai-Medium.ttf
    ├── ZhuqueFangsong-Regular.ttf
    └── jf-openhuninn-2.1.ttf
```

---

## 环境要求（桌面端）

1. **Python 3.8+**（需已加入系统 `PATH`，Windows GUI 通过 `python` 命令调用核心脚本）
2. **Python 依赖**：`fonttools`（用于读取字体元数据与字体子集化）

```bash
pip install fonttools
```

> - 若使用在线网页版 **DuoPub**，无需任何安装，打开浏览器即可使用。
> - 若在 Windows 上使用图形界面 `DuokanEpubPro.exe`，仅需系统自带的 .NET Framework 4.x，无需额外安装运行库。

---

## 使用指导

### 方式一：在线网页版 DuoPub（推荐，免安装、适配手机与电脑）

在线地址：**https://duopub.pages.dev/**

DuoPub 基于 **JSZip + HarfBuzz WASM + `@lingo-reader/mobi-parser`** 在浏览器本地完成电子书解包、格式转换与字体子集化，**原书文件绝不上传任何服务器**。

#### 使用步骤

1. **导入书籍**：打开 [DuoPub](https://duopub.pages.dev/)，拖入或选择 1 本或多本 `.epub` / `.kepub` / `.azw3` / `.kf8` / `.mobi` / `.azw` / `.prc` / `.fb2`（含 `.fb2.zip`）。
2. **选择目标设备**（支持多选）：
   - **Kindle（Send to Kindle）**：按需对本书实际用到的字体槽位进行 WASM 精准子集化内嵌，升级弹窗脚注并修正 `zh-CN` 语言标记。
   - **Kobo / KOReader**：零字体嵌入、零体积膨胀、秒级出片，直接映射到设备本机开源字库。
3. **一键转换与推送**：点击 **开始转换**，完成后点击 **下载 EPUB**：
   - **Kindle 端**：点击结果旁的 **去推送 ↗** 直达亚马逊官方 Send to Kindle 页面上传 `*_KindleSTK.epub`；在 Kindle 打开书籍后，进入 **Aa → 字体 → 选择「出版商字体」** 即可完整还原多字体混排与弹窗脚注。
   - **Kobo / KOReader 端**：展开页面底部「内置开源中文字库」下载全部 7 款开源字体（或从本仓库 `open-fonts/` 复制）到设备 `.adds/koreader/fonts/` 目录（仅需操作一次），再将 `*_KOReader.epub` 拷入设备；在 KOReader 底部菜单确认**关闭「忽略出版商样式」**、**开启「嵌入字体」**。

### 方式二：Windows 图形界面（DuokanEpubPro）

1. 确保已安装 Python 3.8+ 并执行 `pip install fonttools`。
2. 从 [Releases](https://github.com/c30w/epub-duokan-pro/releases) 下载最新 Windows 便携版并解压，双击运行 `DuokanEpubPro.exe`。
3. 将电子书文件或文件夹拖入窗口，勾选目标设备（Kindle / KOReader），点击 **开始转换**。
4. 默认在源文件同目录输出 `书名_KindleSTK.epub` 和/或 `书名_KOReader.epub`。

### 方式三：命令行（跨平台）

```bash
# 同时生成 Kindle 与 KOReader 版本（输出到源文件同目录）
python duokan_epub_compiler.py --input "path/to/book.epub" --kindle --koreader

# 仅生成 Kindle 版本，并指定输出目录与自定义字库目录
python duokan_epub_compiler.py \
  --input "path/to/book.epub" \
  --outdir "path/to/output" \
  --fonts-dir "./open-fonts" \
  --kindle
```

| 参数 | 必填 | 说明 |
| --- | :---: | --- |
| `--input` | 是 | 输入的电子书文件路径 |
| `--outdir` | 否 | 输出目录，留空则输出到源文件同目录 |
| `--fonts-dir` | 否 | 字体目录路径，留空则读取 `duokan-theme.json` 中的 `fontsDir`（默认 `./open-fonts`） |
| `--kindle` | 否 | 生成 Kindle Send to Kindle 专用 EPUB（`*_KindleSTK.epub`） |
| `--koreader` | 否 | 生成 KOReader 专用 EPUB（`*_KOReader.epub`） |

---

## 注意事项与常见问题

1. **不支持受 DRM 加密保护的电子书**：本工具不提供、也不内置任何 DRM 破解功能；若输入受 DRM 加密的 `.azw3` / `.mobi` / `.epub`，解析将会失败或提示无正文内容。
2. **Kindle 阅读器必须开启「出版商字体」**：推送 `*_KindleSTK.epub` 后，在 Kindle 上务必于 **Aa → 字体** 中选择 **出版商字体（Publisher Font）**，否则 Kindle 会覆盖掉内嵌的多看多字体混排。
3. **KOReader 需提前放置配套开源字库**：`*_KOReader.epub` 为实现零体积膨胀未内嵌字体，首次使用前请务必将 `open-fonts/` 下 7 款字体复制到设备 `.adds/koreader/fonts/`（注意与 `duokan-theme.json` / 网页端清单中的字重文件名保持一致，尤其是 `Medium` 字重），并在 KOReader 样式设置中**关闭「忽略出版商样式」**。
4. **超大合集与多卷套装（30MB+）建议**：网页版在浏览器内存中运行 WASM 子集化，转换数十 MB、上千章节的合集（如 40MB+ 全集）时需耗费较多内存与数十秒时间；此类超大合集建议在电脑桌面端浏览器或使用本地 `DuokanEpubPro.exe` / Python CLI 处理。
5. **隐私与数据安全**：网页版（DuoPub）与桌面版（DuokanEpubPro）均 **100% 本地离线处理**，不会向任何第三方服务器上传你的电子书文件或阅读内容（网页版仅在首次转换 Kindle 模式时从静态托管节点按需拉取开源字体文件）。
6. **Send to Kindle 文件大小限制**：亚马逊官方 Send to Kindle 网页端单文件上限通常为 200 MB（邮件推送上限更小）。本工具已采用按需槽位 + 按字子集化策略大幅压缩体积，但原书含海量高清图片时仍请注意单文件大小。

---

## 字体配置与自定义主题

编辑 [duokan-theme.json](duokan-theme.json) 可自定义 8 个语义槽位对应的字体文件：

```json
{
  "fontsDir": "./open-fonts",
  "license": "100% SIL Open Font License 1.1 (Commercial-Free)",
  "slots": {
    "songti":      "SourceHanSerifCN-Medium.otf",
    "biaosong":    "SourceHanSerifCN-Bold.otf",
    "kaiti":       "LXGWWenKai-Medium.ttf",
    "fangsong":    "ZhuqueFangsong-Regular.ttf",
    "heiti":       "SourceHanSansCN-Medium.otf",
    "xihei":       "SourceHanSansCN-Regular.otf",
    "yuanti":      "jf-openhuninn-2.1.ttf",
    "fallbackCJK": "SourceHanSerifCN-Medium.otf"
  }
}
```

---

## 开发与构建说明

### 本地构建 Web 版（Cloudflare Pages）

```bash
cd web
npm install
npm run build
# 生成的 web/dist 目录可直接部署到 Cloudflare Pages
```

### 重新编译 Windows GUI

修改 `DuokanEpubPro.cs` 后，无需安装 Visual Studio，直接使用 Windows 自带的 .NET Framework 4.0 C# 编译器即可重编译：

```powershell
& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" `
  /utf8output /target:winexe /out:DuokanEpubPro.exe `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll `
  DuokanEpubPro.cs
```

---

## 版权声明、开源许可与免责声明

### 1. 本项目源码许可
本项目源代码（`duokan_epub_compiler.py`、`DuokanEpubPro.cs`、`web/public/*`、`web/build.mjs` 等）采用 **[MIT License](LICENSE)** 开源发布。

### 2. 内置开源字库版权（SIL OFL 1.1）
`open-fonts/` 目录随附的全部 7 款中文字体均采用 **SIL Open Font License 1.1 (OFL-1.1)**，允许个人与商业免费使用及随本软件合法分发，各字体版权归原作者所有：
- **思源宋体 / 思源黑体（Source Han Serif CN / Source Han Sans CN）**：Copyright © Adobe / Google
- **霞鹜文楷（LXGW WenKai）**：Copyright © LXGW (落霞孤鹜)
- **朱雀仿宋（Zhuque Fangsong）**：Copyright © TrionesType
- **jf open 粉圆（jf-openhuninn 2.1）**：Copyright © justfont

### 3. 第三方开源组件致谢
本项目在构建与运行过程中使用了以下优秀开源组件（遵循其各自开源协议）：
- **fontTools**（MIT License）
- **HarfBuzz / harfbuzzjs**（Old MIT License）
- **JSZip**（MIT / GPLv3 Dual License）
- **@lingo-reader/mobi-parser**（MIT License）
- **esbuild**（MIT License）

### 4. 电子书版权与免责声明
- 本项目为纯粹的电子书格式排版转换与墨水屏适配工具，**不提供任何受版权保护的电子书资源，亦不提供任何商业闭源字体或 DRM 破解能力**。
- 用户仅可将本工具用于**个人合法拥有、无 DRM 加密的电子书**的私人设备阅读与排版优化，请严格遵守所在国家/地区的著作权法律法规，**严禁将转换产物用于任何形式的侵权传播、盗版分发或商业牟利**。
- 因用户违规使用本工具处理受版权保护或非法获取的文件所产生的一切法律责任，均由用户自行承担，项目作者与贡献者不承担任何连带责任。
- 本软件按“现状（AS IS）”提供，不附带任何明示或暗示的担保；建议在批量处理重要电子书前自行保留原始文件备份。
