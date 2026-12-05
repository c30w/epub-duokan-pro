// app.js - DuoPub 在线转换工具交互逻辑
import { buildEpubTarget } from './compiler.js';
import { convertToEpubBuffer, detectFormat, stripBookExt } from './converters.js';

const dropZone = document.getElementById('dropZone');
const fileInput = document.getElementById('fileInput');
const fileListEl = document.getElementById('fileList');
const btnClear = document.getElementById('btnClear');
const chkKindle = document.getElementById('chkKindle');
const chkKOReader = document.getElementById('chkKOReader');
const btnStart = document.getElementById('btnStart');
const btnStop = document.getElementById('btnStop');
const progressWrap = document.getElementById('progressWrap');
const progressFill = document.getElementById('progressFill');
const progressText = document.getElementById('progressText');
const resultSection = document.getElementById('resultSection');
const resultListEl = document.getElementById('resultList');
const btnDownloadAll = document.getElementById('btnDownloadAll');
const logOutput = document.getElementById('logOutput');
const btnClearLog = document.getElementById('btnClearLog');
const fontTableWrap = document.getElementById('fontTableWrap');

let queuedFiles = [];
let generatedResults = [];
let fontsManifest = null;
let isRunning = false;
let cancelRequested = false;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function appendLog(msg) {
  const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  logOutput.textContent += `\n[${ts}] ${msg}`;
  logOutput.scrollTop = logOutput.scrollHeight;
}

function setLog(msg) {
  logOutput.textContent = msg;
}

function syncButtons() {
  const hasTarget = chkKindle.checked || chkKOReader.checked;
  btnStart.disabled = isRunning || queuedFiles.length === 0 || !hasTarget || !fontsManifest;
  btnClear.hidden = queuedFiles.length === 0 || isRunning;
  btnStop.hidden = !isRunning;
  chkKindle.disabled = isRunning;
  chkKOReader.disabled = isRunning;
}

function renderFileList() {
  fileListEl.innerHTML = '';
  fileListEl.hidden = queuedFiles.length === 0;
  queuedFiles.forEach((file, idx) => {
    const li = document.createElement('li');
    li.className = 'file-item';
    const fmt = detectFormat(file.name).toUpperCase().replace('FB2ZIP', 'FB2.ZIP');
    li.innerHTML = `
      <div class="file-meta">
        <span class="file-name" title="${file.name}">${file.name}</span>
        <span class="file-size"><span class="tag tag-fmt">${fmt}</span> ${formatBytes(file.size)}</span>
      </div>
      <button class="btn-remove" type="button" title="移除" aria-label="移除 ${file.name}">×</button>
    `;
    li.querySelector('.btn-remove').addEventListener('click', () => {
      if (isRunning) return;
      queuedFiles.splice(idx, 1);
      renderFileList();
      syncButtons();
    });
    fileListEl.appendChild(li);
  });
  syncButtons();
}

function addFiles(fileList) {
  let added = 0;
  let skipped = 0;
  for (const file of fileList) {
    if (detectFormat(file.name) === 'unknown') {
      skipped++;
      continue;
    }
    const exists = queuedFiles.some(f => f.name === file.name && f.size === file.size);
    if (!exists) {
      queuedFiles.push(file);
      added++;
    }
  }
  if (skipped > 0) {
    appendLog(`已忽略 ${skipped} 个不支持的文件（仅支持 .epub / .kepub / .azw3 / .mobi / .fb2 / .fb2.zip）`);
  }
  if (added > 0) {
    renderFileList();
  }
}

function revokeOldResults() {
  for (const r of generatedResults) {
    URL.revokeObjectURL(r.url);
  }
  generatedResults = [];
  resultListEl.innerHTML = '';
  resultSection.hidden = true;
  btnDownloadAll.hidden = true;
}

function appendResultItem(item) {
  generatedResults.push(item);
  resultSection.hidden = false;
  btnDownloadAll.hidden = generatedResults.length < 2;

  const li = document.createElement('li');
  li.className = 'result-item';
  const tagClass = item.mode === 'kindle' ? 'tag-kindle' : 'tag-ko';
  const tagLabel = item.mode === 'kindle' ? 'Kindle STK' : 'KOReader';
  const pushBtnHtml = item.mode === 'kindle'
    ? '<a class="btn-push" href="https://www.amazon.com/sendtokindle" target="_blank" rel="noopener noreferrer" title="打开亚马逊 Send to Kindle 网页上传刚才下载的 EPUB">去推送 ↗</a>'
    : '';
  li.innerHTML = `
    <div class="result-meta">
      <span class="result-name" title="${item.filename}">${item.filename}</span>
      <span class="result-sub">
        <span class="tag ${tagClass}">${tagLabel}</span>
        ${formatBytes(item.origSize)} → <strong>${formatBytes(item.blob.size)}</strong>
      </span>
    </div>
    <div class="result-actions">
      <a class="btn-download" href="${item.url}" download="${item.filename}">下载 EPUB</a>
      ${pushBtnHtml}
    </div>
  `;
  resultListEl.appendChild(li);
}

function updateProgress(done, total) {
  progressWrap.hidden = false;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  progressFill.style.width = `${pct}%`;
  progressText.textContent = `${done} / ${total}`;
}

function renderFontTable(manifest) {
  const seenFiles = new Set();
  const rows = [];
  for (const [slot, info] of Object.entries(manifest.slots)) {
    const fileUrl = `${manifest.basePath}${info.file}`;
    const dlCell = seenFiles.has(info.file)
      ? '<span style="color:var(--text-muted)">同上</span>'
      : `<a href="${fileUrl}" download="${info.file}">下载 (${formatBytes(info.size)})</a>`;
    seenFiles.add(info.file);
    rows.push(`
      <tr>
        <td><code>${slot}</code> (${info.label})</td>
        <td>${info.display}</td>
        <td><code>${info.family}</code></td>
        <td>${dlCell}</td>
      </tr>
    `);
  }
  fontTableWrap.innerHTML = `
    <table class="font-table">
      <thead>
        <tr>
          <th>多看语义槽位</th>
          <th>开源字体</th>
          <th>KOReader 内部字体名</th>
          <th>字体文件</th>
        </tr>
      </thead>
      <tbody>${rows.join('')}</tbody>
    </table>
  `;
}

// 事件绑定
dropZone.addEventListener('click', () => {
  if (!isRunning) fileInput.click();
});
dropZone.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && !isRunning) {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener('change', e => {
  addFiles(e.target.files);
  fileInput.value = '';
});
dropZone.addEventListener('dragover', e => {
  e.preventDefault();
  if (!isRunning) dropZone.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('drag-over');
});
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  if (!isRunning && e.dataTransfer?.files) {
    addFiles(e.dataTransfer.files);
  }
});

btnClear.addEventListener('click', () => {
  if (isRunning) return;
  queuedFiles = [];
  renderFileList();
});

chkKindle.addEventListener('change', syncButtons);
chkKOReader.addEventListener('change', syncButtons);
btnClearLog.addEventListener('click', () => setLog('日志已清空。'));

btnStop.addEventListener('click', () => {
  cancelRequested = true;
  appendLog('正在请求中止后续任务...');
});

btnDownloadAll.addEventListener('click', () => {
  generatedResults.forEach((item, idx) => {
    setTimeout(() => {
      const a = document.createElement('a');
      a.href = item.url;
      a.download = item.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, idx * 250);
  });
});

btnStart.addEventListener('click', async () => {
  if (isRunning || queuedFiles.length === 0) return;

  const modes = [];
  if (chkKOReader.checked) modes.push('koreader');
  if (chkKindle.checked) modes.push('kindle');
  if (modes.length === 0) return;

  isRunning = true;
  cancelRequested = false;
  revokeOldResults();
  setLog('开始批量转换任务（100% 本地浏览器运算）...');
  syncButtons();

  const totalTasks = queuedFiles.length * modes.length;
  let doneTasks = 0;
  updateProgress(0, totalTasks);

  try {
    for (let i = 0; i < queuedFiles.length; i++) {
      if (cancelRequested) break;
      const file = queuedFiles[i];
      const baseName = stripBookExt(file.name);
      appendLog(`==================================================`);
      appendLog(`[${i + 1}/${queuedFiles.length}] 读取书籍: ${file.name} (${formatBytes(file.size)})`);

      let buf;
      try {
        buf = await convertToEpubBuffer(file, appendLog);
      } catch (err) {
        appendLog(`[失败] 无法解析 ${file.name}: ${err.message || err}`);
        console.error(err);
        doneTasks += modes.length;
        updateProgress(doneTasks, totalTasks);
        continue;
      }

      for (const mode of modes) {
        if (cancelRequested) break;
        const suffix = mode === 'kindle' ? '_KindleSTK.epub' : '_KOReader.epub';
        const outName = `${baseName}${suffix}`;
        appendLog(`>>> 生成 ${mode === 'kindle' ? 'Kindle STK' : 'KOReader'} 版本 -> ${outName}`);

        try {
          const { blob } = await buildEpubTarget(buf, mode, fontsManifest, appendLog);
          const url = URL.createObjectURL(blob);
          appendResultItem({
            filename: outName,
            mode,
            origSize: file.size,
            blob,
            url
          });
          appendLog(`[完成] ${outName} (${formatBytes(blob.size)})`);
        } catch (err) {
          appendLog(`[失败] ${outName}: ${err.message || err}`);
          console.error(err);
        }

        doneTasks++;
        updateProgress(doneTasks, totalTasks);
      }
    }

    appendLog(`==================================================`);
    appendLog(cancelRequested ? '任务已中止。' : '全部转换完成！点击上方「下载 EPUB」保存文件。');
  } finally {
    isRunning = false;
    syncButtons();
  }
});

// 初始化加载字体清单
(async function init() {
  try {
    const resp = await fetch('./fonts-manifest.json');
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    fontsManifest = await resp.json();
    renderFontTable(fontsManifest);
    syncButtons();
  } catch (err) {
    appendLog(`[错误] 加载内置开源字体清单失败: ${err.message}`);
  }
})();
