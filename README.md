# Folio Reader

本地桌面端 AI 阅读工具（Electron + React + TypeScript + Vite），支持 PDF、EPUB、TXT、Markdown 阅读、划线高亮做笔记、AI 流式划词解释，以及一键同步到 Trilium Notes / TriliumNext。

## 功能概览

- **多格式本地阅读**：
  - `PDF`：基于 `pdfjs-dist`（Canvas + TextLayer 文本层 + 目录大纲 + 缩放/翻页 + 坐标级高亮/下划线叠加）
  - `EPUB`：基于 `epubjs`（CFI 精确进度与划线持久化 + 目录跳转 + 主题与字号同步）
  - `TXT` / `Markdown`：内置排版渲染（自动检测 UTF-8 / GB18030 编码，提取标题/章节目录）
- **划线、高亮与批注**：
  - 选中文本弹出悬浮工具条：5 色高亮、下划线、添加批注、AI 解释、直发 Trilium
  - 右侧笔记面板支持点击回跳原文、编辑批注、切换颜色与样式、删除
- **AI 阅读解释（三档 Agent 强度）**：
  - 通过 Electron 主进程直连任何 OpenAI 兼容接口（OpenAI、DeepSeek、Ollama、LM Studio、硅基流动等），无 CORS 问题
  - 支持 SSE 流式输出、快捷提示词、多轮追问、**框选截图多模态提问**（适配扫描版 / 图片型 PDF）
  - 右侧 AI 栏底部可一键切换 **Agent 强度**：
    - **低强度**：仅发送选中文本/截图（省 Token）
    - **中强度**：附带当前整页 / 当前章节正文精读（默认）
    - **高强度**：Agent 方式在全书中自动搜索与阅读相关页/段落交叉印证，并标注参考来源
  - 一键将 AI 解释保存为批注，或直接推送到 Trilium
- **三阶段语音交流（STT / TTS / 实时语音）**：
  - **阶段 1**：`Alt + V` 或麦克风按钮录音提问（OpenAI 兼容 `/audio/transcriptions`）+ 回复朗读（默认免费 Windows 系统离线中文语音，也可切换 `/audio/speech` API）
  - **阶段 2**：顶部「连续语音陪读」按钮（免按键 VAD 静音断句 + AI 流式分句朗读 + 开口随时插话打断）
  - **阶段 3**：顶部「实时语音对话」按钮（Electron 主进程桥接 OpenAI Realtime WebSocket API，24kHz PCM16 双向实时对谈）
- **可自定义阅读工作区**：
  - 暖纸 / 纯白 / 夜间三套主题
  - 右侧边栏支持左右拖动调整宽度、AI 输入框支持顶部上下拖动调整高度，并自动记住偏好
  - 支持开机自动启动（打包为 `.exe` 后在设置中开启）
- **Trilium Notes 集成（ETAPI）**：
  - 支持连接测试、单条批注推送、AI 问答直发、整本书笔记汇总导出
  - 可开启「按书籍自动归档」，自动在 Trilium 中为每本书创建 `《书名》阅读笔记` 父节点
- **本地存储（支持自定义目录）**：
  - 默认保存在 `%APPDATA%\folio-reader\folio-data\`（Windows），包含 `library.json`（书架与进度）、`annotations/`（划线与批注）、`chats/`（AI 对话记录）
  - 可在「设置 → 笔记与数据存储位置」中自定义目录（如网盘 / Git 仓库），支持一键打开目录、恢复默认并自动迁移现有数据

## 快速开始

```bash
# 安装依赖
npm install

# 开发模式（热更新 + Electron）
npm run dev

# 类型检查与生产构建
npm run typecheck
npm run build

# 启动已构建的客户端
npm start

# 打包为 Windows 解压直启版 (.exe，推荐，启动最快且无需下载 NSIS)
npm run dist:dir
# 产物位置：release/win-unpacked/Folio Reader.exe

# 若网络可访问 GitHub，也可打包单文件绿色版
npm run dist
```

> 提示：在客户端右上角「设置 → 客户端启动」中可勾选「开机自动启动 Folio Reader」（打包为 `.exe` 后生效）。

## Trilium Notes 配置说明

1. 打开 Trilium Notes（或 TriliumNext）→ **选项 (Options)** → **ETAPI** → 创建新的 Token。
2. 在 Folio Reader 右上角打开「设置」：
   - **服务地址**：桌面版通常为 `http://127.0.0.1:37840`（Docker/服务端通常为 `http://127.0.0.1:8080`）。
   - **ETAPI Token**：粘贴刚才生成的令牌。
   - **父笔记 ID**：默认 `root`，也可填入某篇指定笔记的 Note ID。
3. 点击「测试连接」验证通过后保存即可。

## 常用快捷键

- `Ctrl + 滚轮`：PDF 放大 / 缩小
- `Ctrl + +` / `Ctrl + -` / `Ctrl + 0`：PDF 放大 / 缩小 / 重置 100%
- `滚轮`：连续上下滚动阅读 PDF / 竖向阅读 EPUB
- `PageUp` / `PageDown` / `←` / `→`：PDF 翻页（EPUB 切换章节）
- `Home` / `End`：跳转到 PDF 首页 / 末页
- `H`：切换 PDF 抓手工具（放大后拖动视图）；也可**按住空格键**临时拖动
- `Ctrl + Shift + S`：框选截图并发送到 AI（适用于扫描版 / 图片型 PDF）
- `Alt + V`：开始 / 结束语音提问（STT）
- `Ctrl + Z` / `Ctrl + Y`（或 `Ctrl + Shift + Z`）：批注撤销 / 重做
- `Esc`：取消截图或关闭划词浮窗

## 目录结构

```
electron/
  main.ts            # Electron 主进程与 IPC 路由
  preload.ts         # 安全预加载桥接 (contextBridge)
  storage.ts         # 本地 JSON 持久化（书架/批注/对话/设置）
  book-index.ts      # 高强度 Agent 本地全文检索索引
  ai-service.ts      # OpenAI 兼容流式 AI 与 Agent 循环
  trilium-service.ts # Trilium ETAPI 客户端
shared/
  types.ts           # 主进程与渲染进程共享类型
src/
  components/
    LibraryView.tsx       # 书架与拖拽导入
    ReaderView.tsx        # 阅读器主布局与业务联动
    PdfViewer.tsx         # PDF 连续滚动、CMap 中文支持与抓手工具
    EpubViewer.tsx        # EPUB 竖向滚动阅读器与 CFI 高亮
    TextViewer.tsx        # TXT / Markdown 阅读器
    SelectionPopover.tsx  # 划词悬浮工具栏
    ScreenshotOverlay.tsx # 框选截图提问遮罩
    AiPanel.tsx           # AI 流式解释侧栏（含底部强度切换与高度调节）
    NotesPanel.tsx        # 批注与 Trilium 同步侧栏
    SettingsModal.tsx     # AI、Trilium 与开机启动设置弹窗
  styles.css         # 暖纸 / 纯白 / 夜间三套主题样式
  utils.ts           # 公共工具与高亮色板
scripts/
  copy-pdfjs-assets.mjs # 构建前复制 pdfjs CMap 与标准字体
  dev.mjs               # Windows 友好的开发启动脚本
```

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
