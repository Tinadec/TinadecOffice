# TinadecOffice 白皮书与学术论文集（中英双版 / Bilingual Edition）

> 基线日期：2026-12-29 · 对标基线代码：`TinadecOffice`（`v0.6.7` / `GraphSeedPack v4.1.0`）与 `TinadecCore`（`.NET 11` / MIT）

本目录收录 **TinadecOffice** 面向 2026 年后自主 Agent Harness 时代（Codex、Claude Code、DeepSeek `dsh-superagent`、MiniMax Code、Bilibili Index 等成为重要基线之后）的**系统技术白皮书**与**三篇学术论文成稿**。全套文档均提供**中英双版 Markdown 源码、双语本地化矢量架构图与统一纯黑品牌 SVG 排版的 PDF 成稿**（共 8 份 PDF / 8 份 Markdown）：

| 文档 | 中文版（ZH-CN） | 英文版（EN） | 目标轨道与主题 |
| :--- | :--- | :--- | :--- |
| **技术白皮书（总纲）** | [PDF](whitepaper-tinadec-office.zh-CN.pdf) · [MD](whitepaper-tinadec-office.zh-CN.md) | [PDF](whitepaper-tinadec-office.en.pdf) · [MD](whitepaper-tinadec-office.en.md) | 超越单循环 CLI Harness：四产品解耦、Core 唯一权威、DmaEA、Super Agent 伙伴与跨端协同全景 |
| **Paper 1（DmaEA 运行时）** | [PDF](paper-1-dmaea-runtime.zh-CN.pdf) · [MD](paper-1-dmaea-runtime.zh-CN.md) | [PDF](paper-1-dmaea-runtime.en.pdf) · [MD](paper-1-dmaea-runtime.en.md) | arXiv `cs.SE` / `cs.MA` · 治理层与执行层分离、写域租约与 Worktree 隔离、全双工恢复、延迟工具加载 |
| **Paper 2（Super Agent · 长对话/长记忆）** | [PDF](paper-2-companion-memory-long-context.zh-CN.pdf) · [MD](paper-2-companion-memory-long-context.zh-CN.md) | [PDF](paper-2-companion-memory-long-context.en.pdf) · [MD](paper-2-companion-memory-long-context.en.md) | arXiv `cs.AI` / `cs.HC` · Companion 元控制面、有界自主、四层账本↔MD 双向投影、KV-Cache 热窗与微压缩 |
| **Paper 3（跨设备零信任协同）** | [PDF](paper-3-cross-device-zero-trust-peers.zh-CN.pdf) · [MD](paper-3-cross-device-zero-trust-peers.zh-CN.md) | [PDF](paper-3-cross-device-zero-trust-peers.en.pdf) · [MD](paper-3-cross-device-zero-trust-peers.en.md) | arXiv `cs.CR` / `cs.DC` · Local-Core-as-Authority、影子投影与受控接管、L1/L2/L3 盲转发与双栈 E2EE |

## 品牌与排版规范

* 首页左上角眉题与正文页眉统一采用官网官方 **纯黑（`#000000`）`BrandMark` + `BrandWordmark` 矢量 SVG 横排锁标**。
* 每份 PDF 均为 **Page 1 封面摘要 + 双栏架构总览图 → Page 2 自动解析精确页码的可点击目录（`目录` / `Contents`）→ 正文**（全彩语义分色 SVG 架构图、`booktabs` 学术三线表、KaTeX 数学公式、无灰底学术等宽标识）。

## 事实基线与实验口径说明

1. **架构与实现事实**：文中所有模块边界、状态机、协议词表、阈值常量与工具面均严格对应 `TinadecOffice` / `TinadecCore` 当前工作树实现，不引入未落地或虚假接口。
2. **实验数据诚实原则**：三篇学术论文中的评测章节已给出可直接执行的对照基线、消融实验设计与定量指标协议；涉及 `tinadec-bench` 多模式大规模消融、长程 KV-Cache 实测曲线、跨公网中继延迟压测与用户研究的实测数值位置均以 `[Pending Execution]` 显式标注，避免任何未经实跑的估算数字。
3. **公私边界**：Paper 3 与白皮书跨端章节仅引用已公开于 `TinadecOffice` 与 `TinadecCore` 的 `Peers` 架构与 [Denv 统一网络对齐规范](../denv-unified-network-alignment.zh-CN.md) 中已落地的接入协议；未公开的商业化与私有 Denv 规划仍保留于组织私有仓库 `Tinadec/withdocs`。
