using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace DuokanEpubPro
{
    public class MainForm : Form
    {
        private ListBox lstFiles;
        private Button btnAddFiles, btnAddFolder, btnClearFiles;
        private CheckBox chkKindle, chkKOReader, chkSameAsSource;
        private TextBox txtOutputDir, txtFontsDir;
        private Button btnBrowseOut, btnBrowseFonts;
        private Button btnStart, btnStop;
        private ProgressBar progressBar;
        private TextBox txtLog;

        private readonly string workDir;
        private volatile bool cancelRequested = false;
        private Process currentProc = null;

        public MainForm()
        {
            workDir = AppDomain.CurrentDomain.BaseDirectory;
            InitializeUI();
        }

        private void InitializeUI()
        {
            Text = "多看精排双端转换器 (Kindle STK & Kobo KOReader)";
            Size = new Size(820, 660);
            MinimumSize = new Size(740, 580);
            StartPosition = FormStartPosition.CenterScreen;
            Font = new Font("Microsoft YaHei UI", 9F);
            AllowDrop = true;
            DragEnter += OnDragEnter;
            DragDrop += OnDragDrop;

            int pad = 12;

            // 1. 输入文件区
            GroupBox grpInput = new GroupBox { Text = "1. 待转换 EPUB 书籍（可直接拖入文件或文件夹）", Left = pad, Top = pad, Width = 780, Height = 155, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
            lstFiles = new ListBox { Left = 10, Top = 22, Width = 640, Height = 120, HorizontalScrollbar = true, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right | AnchorStyles.Bottom };
            btnAddFiles = new Button { Text = "添加 EPUB...", Left = 660, Top = 22, Width = 108, Height = 30, Anchor = AnchorStyles.Top | AnchorStyles.Right };
            btnAddFolder = new Button { Text = "添加文件夹...", Left = 660, Top = 60, Width = 108, Height = 30, Anchor = AnchorStyles.Top | AnchorStyles.Right };
            btnClearFiles = new Button { Text = "清空列表", Left = 660, Top = 98, Width = 108, Height = 30, Anchor = AnchorStyles.Top | AnchorStyles.Right };

            btnAddFiles.Click += delegate { AddEpubFiles(); };
            btnAddFolder.Click += delegate { AddEpubFolder(); };
            btnClearFiles.Click += delegate { lstFiles.Items.Clear(); };

            grpInput.Controls.AddRange(new Control[] { lstFiles, btnAddFiles, btnAddFolder, btnClearFiles });
            Controls.Add(grpInput);

            // 2. 输出目标与目录区
            GroupBox grpOpts = new GroupBox { Text = "2. 目标设备与目录设置", Left = pad, Top = 176, Width = 780, Height = 150, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };

            chkKindle = new CheckBox { Text = "Kindle (Send to Kindle 专用 EPUB：多看字体精准子集化嵌入 + 弹窗脚注)", Left = 14, Top = 24, Width = 540, Checked = true };
            chkKOReader = new CheckBox { Text = "Kobo / KOReader 专用 EPUB（调用设备本机多看字库，0 膨胀极速出片）", Left = 14, Top = 50, Width = 540, Checked = true };

            chkSameAsSource = new CheckBox { Text = "输出到源文件同目录", Left = 570, Top = 24, Width = 180, Checked = true, Anchor = AnchorStyles.Top | AnchorStyles.Right };
            chkSameAsSource.CheckedChanged += delegate
            {
                txtOutputDir.Enabled = !chkSameAsSource.Checked;
                btnBrowseOut.Enabled = !chkSameAsSource.Checked;
            };

            Label lblOut = new Label { Text = "输出目录:", Left = 14, Top = 86, Width = 68 };
            txtOutputDir = new TextBox { Left = 86, Top = 82, Width = 604, Enabled = false, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
            btnBrowseOut = new Button { Text = "浏览...", Left = 698, Top = 80, Width = 68, Height = 25, Enabled = false, Anchor = AnchorStyles.Top | AnchorStyles.Right };
            btnBrowseOut.Click += delegate { BrowseFolder(txtOutputDir); };

            Label lblFonts = new Label { Text = "多看字库:", Left = 14, Top = 118, Width = 68 };
            txtFontsDir = new TextBox { Left = 86, Top = 114, Width = 604, Text = Path.Combine(workDir, "open-fonts"), Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
            btnBrowseFonts = new Button { Text = "浏览...", Left = 698, Top = 112, Width = 68, Height = 25, Anchor = AnchorStyles.Top | AnchorStyles.Right };
            btnBrowseFonts.Click += delegate { BrowseFolder(txtFontsDir); };

            grpOpts.Controls.AddRange(new Control[]
            {
                chkKindle, chkKOReader, chkSameAsSource,
                lblOut, txtOutputDir, btnBrowseOut,
                lblFonts, txtFontsDir, btnBrowseFonts
            });
            Controls.Add(grpOpts);

            // 3. 按钮与进度条
            btnStart = new Button { Text = "开始转换", Left = pad, Top = 336, Width = 140, Height = 34, BackColor = Color.FromArgb(0, 120, 215), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            btnStop = new Button { Text = "停止", Left = 164, Top = 336, Width = 90, Height = 34, Enabled = false };
            progressBar = new ProgressBar { Left = 266, Top = 340, Width = 526, Height = 26, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };

            btnStart.Click += delegate { StartConversion(); };
            btnStop.Click += delegate { StopConversion(); };

            Controls.AddRange(new Control[] { btnStart, btnStop, progressBar });

            // 4. 实时日志
            txtLog = new TextBox
            {
                Left = pad,
                Top = 380,
                Width = 780,
                Height = 230,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                BackColor = Color.FromArgb(24, 24, 24),
                ForeColor = Color.FromArgb(230, 230, 230),
                Font = new Font("Consolas", 9F),
                Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right
            };
            Controls.Add(txtLog);
        }

        private void OnDragEnter(object sender, DragEventArgs e)
        {
            if (e.Data.GetDataPresent(DataFormats.FileDrop))
                e.Effect = DragDropEffects.Copy;
        }

        private void OnDragDrop(object sender, DragEventArgs e)
        {
            string[] dropped = (string[])e.Data.GetData(DataFormats.FileDrop);
            foreach (string path in dropped) AddPath(path);
        }

        private static bool IsSupportedBook(string path)
        {
            string low = path.ToLowerInvariant();
            return low.EndsWith(".epub") || low.EndsWith(".kepub") || low.EndsWith(".azw3")
                || low.EndsWith(".kf8") || low.EndsWith(".mobi") || low.EndsWith(".azw")
                || low.EndsWith(".prc") || low.EndsWith(".fb2") || low.EndsWith(".fb2.zip");
        }

        private void AddPath(string path)
        {
            if (File.Exists(path) && IsSupportedBook(path))
            {
                if (!lstFiles.Items.Contains(path)) lstFiles.Items.Add(path);
            }
            else if (Directory.Exists(path))
            {
                foreach (string f in Directory.GetFiles(path, "*.*", SearchOption.TopDirectoryOnly))
                {
                    if (IsSupportedBook(f) && !lstFiles.Items.Contains(f)) lstFiles.Items.Add(f);
                }
            }
        }

        private void AddEpubFiles()
        {
            using (OpenFileDialog ofd = new OpenFileDialog())
            {
                ofd.Filter = "电子书 (*.epub;*.kepub;*.azw3;*.mobi;*.fb2;*.fb2.zip)|*.epub;*.kepub;*.azw3;*.kf8;*.mobi;*.azw;*.prc;*.fb2;*.zip";
                ofd.Multiselect = true;
                if (ofd.ShowDialog() == DialogResult.OK)
                {
                    foreach (string f in ofd.FileNames) AddPath(f);
                }
            }
        }

        private void AddEpubFolder()
        {
            using (FolderBrowserDialog fbd = new FolderBrowserDialog())
            {
                if (fbd.ShowDialog() == DialogResult.OK) AddPath(fbd.SelectedPath);
            }
        }

        private void BrowseFolder(TextBox target)
        {
            using (FolderBrowserDialog fbd = new FolderBrowserDialog())
            {
                if (Directory.Exists(target.Text)) fbd.SelectedPath = target.Text;
                if (fbd.ShowDialog() == DialogResult.OK) target.Text = fbd.SelectedPath;
            }
        }

        private void AppendLog(string line)
        {
            if (IsDisposed) return;
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(AppendLog), line);
                return;
            }
            txtLog.AppendText(line + Environment.NewLine);
        }

        private void SetUiRunning(bool running)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<bool>(SetUiRunning), running);
                return;
            }
            btnStart.Enabled = !running;
            btnStop.Enabled = running;
            btnAddFiles.Enabled = !running;
            btnAddFolder.Enabled = !running;
            btnClearFiles.Enabled = !running;
            chkKindle.Enabled = !running;
            chkKOReader.Enabled = !running;
        }

        private void UpdateProgress(int val, int max)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<int, int>(UpdateProgress), val, max);
                return;
            }
            progressBar.Maximum = Math.Max(1, max);
            progressBar.Value = Math.Min(val, progressBar.Maximum);
        }

        private void StopConversion()
        {
            cancelRequested = true;
            try
            {
                if (currentProc != null && !currentProc.HasExited) currentProc.Kill();
            }
            catch { }
            AppendLog("[已中止]");
        }

        private void StartConversion()
        {
            if (lstFiles.Items.Count == 0)
            {
                MessageBox.Show("请先添加或拖入至少一本 EPUB。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            if (!chkKindle.Checked && !chkKOReader.Checked)
            {
                MessageBox.Show("请至少勾选 Kindle 或 KOReader 之一。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            List<string> epubs = new List<string>();
            foreach (object item in lstFiles.Items) epubs.Add((string)item);

            bool doKindle = chkKindle.Checked;
            bool doKOReader = chkKOReader.Checked;
            bool sameDir = chkSameAsSource.Checked;
            string outDir = txtOutputDir.Text.Trim();
            string fontsDir = txtFontsDir.Text.Trim();

            if (!sameDir && string.IsNullOrEmpty(outDir))
            {
                MessageBox.Show("请选择输出目录或勾选「输出到源文件同目录」。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            txtLog.Clear();
            cancelRequested = false;
            SetUiRunning(true);

            Thread t = new Thread(delegate ()
            {
                string pyScript = Path.Combine(workDir, "duokan_epub_compiler.py");
                if (!File.Exists(pyScript))
                {
                    AppendLog("错误：未找到 duokan_epub_compiler.py");
                    SetUiRunning(false);
                    return;
                }

                UpdateProgress(0, epubs.Count);
                for (int i = 0; i < epubs.Count; i++)
                {
                    if (cancelRequested) break;
                    string epub = epubs[i];
                    AppendLog("============================================================");
                    AppendLog(string.Format("[{0}/{1}] 处理: {2}", i + 1, epubs.Count, Path.GetFileName(epub)));

                    StringBuilder args = new StringBuilder();
                    args.AppendFormat("-u \"{0}\" --input \"{1}\"", pyScript, epub);
                    if (!sameDir) args.AppendFormat(" --outdir \"{0}\"", outDir);
                    if (!string.IsNullOrEmpty(fontsDir)) args.AppendFormat(" --fonts-dir \"{0}\"", fontsDir);
                    if (doKindle) args.Append(" --kindle");
                    if (doKOReader) args.Append(" --koreader");

                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = "python";
                    psi.Arguments = args.ToString();
                    psi.WorkingDirectory = workDir;
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.RedirectStandardOutput = true;
                    psi.RedirectStandardError = true;
                    psi.StandardOutputEncoding = Encoding.UTF8;
                    psi.StandardErrorEncoding = Encoding.UTF8;
                    psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";

                    using (Process p = new Process())
                    {
                        p.StartInfo = psi;
                        currentProc = p;
                        p.OutputDataReceived += delegate (object s, DataReceivedEventArgs e)
                        {
                            if (!string.IsNullOrEmpty(e.Data)) AppendLog(e.Data);
                        };
                        p.ErrorDataReceived += delegate (object s, DataReceivedEventArgs e)
                        {
                            if (!string.IsNullOrEmpty(e.Data)) AppendLog("[ERR] " + e.Data);
                        };
                        p.Start();
                        p.BeginOutputReadLine();
                        p.BeginErrorReadLine();
                        p.WaitForExit();
                        currentProc = null;
                    }
                    UpdateProgress(i + 1, epubs.Count);
                }

                AppendLog("\n============================================================");
                AppendLog(cancelRequested ? "任务已中止。" : "全部转换完成！（零临时文件残留）");
                SetUiRunning(false);
            });
            t.IsBackground = true;
            t.Start();
        }

        [STAThread]
        public static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}