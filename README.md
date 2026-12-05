# epub-duokan-pro

多看精排 EPUB 双端编译器：将多看（Duokan）或中文精排 EPUB 一键编译为 **Kindle (Send to Kindle)** 专用 EPUB 与 **Kobo / KOReader** 专用 EPUB，自动修复失效的外部字体引用并保留原书精排语义。

- **在线体验（纯浏览器本地运行，零上传）**：https://duopub.pages.dev

## 功能特性

- **双端精准输出**
  - **Kindle (`*_KindleSTK.epub`)**：按全书实际出现的字符对字体进行精准子集化（Subset）后内嵌，显著减小文件体积并兼容亚马逊 Send to Kindle；同步升级多看脚注为标准 EPUB 3 弹窗脚注。
  - **Kobo / KOReader (`*_KOReader.epub`)**：自动读取字体文件内部真实 Family Name，改写 CSS 直接调用设备本机字库，零体积膨胀、极速出片。
- **智能字体归槽与白名单保护**
  - 自动检测 EPUB 内真实存在的内嵌字体并加入白名单保护，不被覆盖。
  - 将多看私有字体名（如 `DK-SONGTI`、`DK-KAITI`、`DK-HEITI` 等）及常见中文字体名按语义归入 8 个字体槽位（宋体、标宋、楷体、仿宋、黑体、细黑、圆体、CJK 兜底）。
  - 支持西文衬线体（如 Times New Roman、Georgia 等）中英分流显示。
- **多格式支持（网页版 DuoPub）**
  - 在线版支持直接拖入 `.epub` / `.azw3` / `.kf8` / `.mobi` / `.azw` / `.prc` / `.fb2` / `.fb2.zip`；非 EPUB 格式在浏览器本地自动转为标准 EPUB 3 后再进行多看精排双端编译。
- **开箱即用的开源字库**
  - 仓库内置 7 款 **SIL Open Font License 1.1** 开源中文字体（位于 `open-fonts/`），无商业版权风险。
- **GUI 与 CLI 双模式**
  - 提供 Windows 桌面图形界面（`DuokanEpubPro.exe`），支持拖拽单个 EPUB 或整个文件夹批量转换。
  - 提供纯 Python 命令行脚本（`duokan_epub_compiler.py`），可在 Windows / macOS / Linux 上直接运行。

## 目录结构

```text
epub-duokan-pro/
├── DuokanEpubPro.exe          # Windows GUI 启动程序（.NET Framework 4.0）
├── DuokanEpubPro.cs           # Windows GUI 源码（WinForms）
├── duokan_epub_compiler.py    # 核心编译与字体子集化引擎（Python）
├── duokan-theme.json          # 字体目录与 8 槽位映射配置
├── deploy-open-fonts.ps1      # 开源字体一键下载/更新与重编译脚本
├── wrangler.jsonc             # Cloudflare Workers Static Assets 配置
├── web/                       # 纯浏览器端在线转换 Web 应用（HarfBuzz WASM + JSZip）
│   ├── public/                # 前端源码与静态资源（含 converters.js / compiler.js / subsetter.js）
│   ├── build.mjs              # 组装 public + vendor + open-fonts 到 web/dist
│   └── package.json
└── open-fonts/                # 内置 SIL OFL 1.1 开源中文字体目录
    ├── SourceHanSerifCN-Regular.otf
    ├── SourceHanSerifCN-Bold.otf
    ├── SourceHanSansCN-Medium.otf
    ├── SourceHanSansCN-Light.otf
    ├── LXGWWenKai-Regular.ttf
    ├── ZhuqueFangsong-Regular.ttf
    └── jf-openhuninn-2.1.ttf
```

## 环境要求

1. **Python 3.8+**（需已加入系统 `PATH`，Windows GUI 通过 `python` 命令调用核心脚本）
2. **Python 依赖**：`fonttools`（用于读取字体元数据与字体子集化）

```bash
pip install fonttools
```

> 若在 Windows 上使用图形界面 `DuokanEpubPro.exe`，仅需系统自带的 .NET Framework 4.x，无需额外安装运行库。

## 使用指导

### 方式一：在线网页版 DuoPub（推荐，免安装、适配手机与电脑）

在线地址：**https://duopub.pages.dev/**

DuoPub 是本项目的纯前端 Web 版本，基于 **JSZip + HarfBuzz WASM + `@lingo-reader/mobi-parser`** 在浏览器本地完成电子书解析、格式转换与字体子集化，**原书绝不上传任何服务器**，电脑与手机浏览器均可直接使用。

#### 使用步骤

1. **导入书籍**：打开 [DuoPub](https://duopub.pages.dev/)，在桌面端直接将 1 本或多本 `.epub` / `.azw3` / `.mobi` / `.fb2`（含 `.fb2.zip`）拖入虚线框（移动端点击选择本地文件即可）。
2. **选择目标设备**（支持多选）：
   - **Kindle（Send to Kindle）**：自动按本书实际汉字进行 WASM 字体子集化并内嵌多看开源字库，同时升级多看弹窗脚注、修正 `zh-CN` 语言标记（开启中文标点挤压）。
   - **Kobo / KOReader**：零字体嵌入、零体积膨胀、秒级出片，直接映射到设备本机多看字库。
3. **一键转换与获取**：点击 **开始转换**，完成后在结果列表点击 **下载 EPUB**：
   - **Kindle 端**：点击结果旁的 **去推送 ↗** 直达亚马逊官方 Send to Kindle 页面上传 `*_KindleSTK.epub`；在 Kindle 打开书籍后，进入 **Aa → 字体 → 选择「出版商字体」** 即可完整还原多字体混排与弹窗脚注。
   - **Kobo / KOReader 端**：展开页面底部「内置开源中文字库」可直接下载 7 款开源字体（或从本仓库 `open-fonts/` 复制）到设备 `.adds/koreader/fonts/` 目录（仅需操作一次），再将 `*_KOReader.epub` 拷入设备；在 KOReader 底部菜单确认**关闭「忽略出版商样式」**、**开启「嵌入字体」**。

> **提示**：Kindle 模式首次转换时会按需从边缘节点拉取所需开源字体并缓存到浏览器内存，同一会话内批量转换多本书无需重复下载。

### 方式二：Windows 图形界面（推荐）

1. 确保已安装 Python 并执行 `pip install fonttools`。
2. 双击运行 `DuokanEpubPro.exe`。
3. 将 `.epub` 文件或包含多个 EPUB 的文件夹直接拖入窗口（或点击「添加 EPUB...」/「添加文件夹...」）。
4. 勾选目标设备：
   - **Kindle (Send to Kindle 专用 EPUB)**
   - **Kobo / KOReader 专用 EPUB**
5. 确认「多看字库」路径（默认自动指向程序同目录的 `open-fonts`），点击 **开始转换**。
6. 转换完成后，默认在源文件同目录生成 `书名_KindleSTK.epub` 和/或 `书名_KOReader.epub`。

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

#### 命令行参数说明

| 参数 | 必填 | 说明 |
| --- | :---: | --- |
| `--input` | 是 | 输入的 `.epub` 文件路径 |
| `--outdir` | 否 | 输出目录，留空则输出到源文件同目录 |
| `--fonts-dir` | 否 | 字体目录路径，留空则读取 `duokan-theme.json` 中的 `fontsDir`（默认 `./open-fonts`） |
| `--kindle` | 否 | 生成 Kindle Send to Kindle 专用 EPUB（`*_KindleSTK.epub`） |
| `--koreader` | 否 | 生成 KOReader 专用 EPUB（`*_KOReader.epub`） |

> **KOReader 配套提示**：若使用 `*_KOReader.epub`，请将 `open-fonts/` 中的字体文件一并复制到设备上的 KOReader 字体目录（通常为 `koreader/fonts/`），以便直接按内部字体名渲染。

## 字体配置与自定义主题

编辑 [duokan-theme.json](duokan-theme.json) 可自定义各语义槽位对应的字体文件：

```json
{
  "fontsDir": "./open-fonts",
  "license": "100% SIL Open Font License 1.1 (Commercial-Free)",
  "slots": {
    "songti":      "SourceHanSerifCN-Regular.otf",
    "biaosong":    "SourceHanSerifCN-Bold.otf",
    "kaiti":       "LXGWWenKai-Regular.ttf",
    "fangsong":    "ZhuqueFangsong-Regular.ttf",
    "heiti":       "SourceHanSansCN-Medium.otf",
    "xihei":       "SourceHanSansCN-Light.otf",
    "yuanti":      "jf-openhuninn-2.1.ttf",
    "fallbackCJK": "SourceHanSerifCN-Regular.otf"
  }
}
```

- `fontsDir` 支持相对路径（相对于项目根目录）或绝对路径。
- 如需重新拉取最新开源字体并重新编译 GUI，可运行 PowerShell 脚本：

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy-open-fonts.ps1
```

## 开发说明

### 核心模块职责

- `duokan_epub_compiler.py`
  - `classify_slot(family_name)`：根据字体名称正则匹配归入对应语义槽位。
  - `strip_broken_font_faces(...)`：清理原书 CSS 中指向缺失文件或 `res:///` 的无效 `@font-face`。
  - `extract_and_rewrite_families(...)`：提取原书使用的字体声明并按目标端（Kindle / KOReader）重写。
  - `upgrade_duokan_xhtml(...)`：注入修补样式并将多看脚注升级为标准弹窗脚注结构。
  - `subset_font_to_file(...)`：基于 `fontTools.subset` 对 Kindle 端字体按正文字符集精准裁剪。
- `DuokanEpubPro.cs`
  - 单文件 C# WinForms 桌面外壳，负责文件队列管理、拖拽交互、实时捕获 Python UTF-8 标准输出日志与进度条更新。
- `web/public/`（DuoPub 纯前端引擎）
  - `converters.js`：纯浏览器端 AZW3 / MOBI / FB2（含 `.fb2.zip`）转标准 EPUB 3 前置流水线。
  - `compiler.js`：1:1 复刻 `duokan_epub_compiler.py` 的浏览器端双端编译引擎。
  - `subsetter.js`：基于 HarfBuzz WASM（`harfbuzz-subset.wasm`）的 OTF/TTF 按字精准子集化模块。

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

## 内置开源字体许可

`open-fonts/` 目录下的全部字体均采用 **SIL Open Font License 1.1**：

- **思源宋体 / 思源黑体（Source Han Serif CN / Source Han Sans CN）**：Adobe / Google
- **霞鹜文楷（LXGW WenKai）**：LXGW
- **朱雀仿宋（Zhuque Fangsong）**：TrionesType
- **jf open 粉圆（jf-openhuninn）**：justfont
