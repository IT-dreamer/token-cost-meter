# Token & Cost Meter

[English](README.md) · **简体中文**

在 Hermes 桌面端实时查看 token 用量、美元费用估算和提示词缓存节省。状态栏和会话面板显示实时数据，
用量账本按日保存，重启后仍可查看。

如果 Hermes 没有上报金额，插件会在有可用费率时给出估算。订阅线路按公开费率算出的参考金额，
不代表实际扣费或已消耗的订阅额度。

![状态栏芯片：输入 505.4k、输出 104.6k、花费 $12.45、缓存命中 97%、今日 $13.16](image/statusbar-chip-zh.png)

## 功能

- **状态栏用量指标** —— 输入 / 输出 token、本次会话花费、缓存命中率、今日累计。
- **会话面板** —— 本次会话明细、适用单价及其来源、缓存节省。
- **用量账本** —— 按模型汇总，每日记录保留 400 天；可导出 CSV 或复制 JSON。
- **中英双语界面** —— 跟随应用语言自动切换。

## 安装

从 [Hermes 官方插件市场](https://hermesagent.com/marketplace/token-cost-meter)安装：

```bash
hermes plugins install token-cost-meter
```

然后在桌面应用中到 **Capabilities → Plugins** 打开它的 **Desktop** 开关。要显示持久化会话和累计用量，
还要在想查看的 profile 中安装完整插件包并启用后端：

```bash
hermes -p <profile> plugins enable token-cost-meter
```

单独安装 `plugin.js` 仍可用，但只显示桌面观测到的用量。

想直接从 GitHub 安装最新提交（未经审核的自定义来源）：

```bash
hermes plugins install IT-dreamer/token-cost-meter
```

手动安装与固定提交版本：[docs/TECHNICAL.md](docs/TECHNICAL.md#install-options)（英文）。

## 桌面端实拍

右侧的 **Tokens & Cost** 标签页显示当前会话的 token 明细、缓存命中率，以及费用估算采用的费率。

![Hermes 桌面端的会话面板，显示 DeepSeek Flash 用量、94% 的缓存命中率和估算来源](image/desktop-session.png)

点击状态栏的用量数字，或从左侧边栏选择 **Tokens & Cost**，即可打开账本，按时间范围查看各模型的用量。

![Hermes 桌面端的用量账本，显示时间筛选、按模型汇总的估算费用，以及导出 CSV 和复制 JSON 的按钮](image/desktop-ledger.png)

## 范围与准确性

- **会话累计** —— 包含 Hermes 已持久化的子代理、后台 review 和辅助模型调用；已记录费用可能不完整，不等于账单。
- **Profile 累计** —— 账本页显示所选 profile 仍保留的用量，包括 Hermes 已记录的 CLI、Bot Chat、Kanban 工作。跨 profile 时切到执行方查看，不自动归到发起者会话。
- **按日账本和导出** —— 仍只覆盖桌面观测到的用量。累计数据无法精确还原每日分布，所以单独显示，不叠加到按日账本。
- **按 profile 隔离** —— 后端通过 Hermes 只读该 profile 的用量数据库，不向外部定价服务发送用量。

计价顺序、token 计费、账本细节与费率表刷新：[docs/TECHNICAL.md](docs/TECHNICAL.md)（英文）。

## 许可

Apache-2.0
