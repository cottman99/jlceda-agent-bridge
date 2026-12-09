# Copy for AI — 嘉立创 EDA 选区 AI 胶囊

一键把嘉立创 EDA / EasyEDA Pro（V4.1 / V4.2 / V5+）的当前选区压缩成高密度（`< 350 token`）AI 语义上下文，或通过 **EDA Bridge Runtime** 写入原生双格式剪贴板胶囊（`eda://c/<id>`），直接粘贴进 Codex、DeepSeek Harness、Claude Code 或任意 AI 对话框。

## 核心能力

- **原理图（SCH）与符号编辑器**：自动提取选中器件的位号、型号、制造商、LCSC `C#` 编号、封装、全部引脚与网络、1-hop 邻接器件、关联 ERC/DRC；空选区时自动输出图页总览（IC 列表、电源网络、网络数）。符号编辑模式下提取引脚定义表。
- **PCB 与封装编辑器**：自动提取走线网络/层/线宽/整条 `getEntireTrack(true)` 总长与过孔数、差分对（自动计算配对网络与长度差 `ΔL`）、等长组、叠层配置、附近 DRC 违规、3D 包围盒；空选区输出板级总览。封装编辑模式下输出焊盘表（编号、层、坐标、形状、钻孔、阻焊/钢网扩展）。
- **底部器件库面板**：自动提取当前选中器件/符号/封装的 MPN、LCSC `C#`、封装、立创基础库/扩展库分类及关键电气属性。
- **零权限独立模式（Standalone · 默认）**：无需开启“外部交互权限”，通过内置非模态悬浮胶囊（Mini-HUD）自动复制并提供一键复制兜底。
- **连接模式（Connected · `eda://c/<id>`）**：开启外部交互权限后自动连接本地 `eda-bridge-runtime`，写入原生 OS 双格式剪贴板（Codex 资源卡片 + DSH 芯片）并触发 MCP `list_changed`。
- **跨版本兼容（V4.1 / V4.2 / V5）**：
  - 快捷键 `Ctrl+Shift+C` 自动适配 V4.2+ `sys_ShortcutKey.register` 与 V4.1 `registerShortcutKey`。
  - 原生右键菜单自动运行时探测：在 EDA V5 上一键注入全部 46 个原生右键菜单点（24 SCH + 15 PCB + 7 底部库）；在 V4.1/V4.2 上零报错降级并支持可选底部库右键菜单挂接。
- **外部 API（`jlcedaCopyForAi`）**：向外部脚本与桥接器暴露 `captureCurrent`、`highlight`、`locate`、`clearMarkers`、`status`。

## 安装与构建

```bash
npm install
npm run typecheck
npm test
npm run build
```

构建完成后将在 `build/jlceda-copy-for-ai-0.6.0.eext` 生成可直接导入嘉立创 EDA 专业版扩展管理器的 `.eext` 安装包。
