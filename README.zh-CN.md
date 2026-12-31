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

然后在桌面应用中到 **Capabilities → Plugins** 打开它的 **Desktop** 开关；如果是手动拷入的文件，
按 **⌘K → Reload desktop plugins**。无需修改 `config.yaml`——这是纯前端插件。

想直接从 GitHub 安装最新提交（未经审核的自定义来源）：

```bash
hermes plugins install IT-dreamer/token-cost-meter
```

从 GitHub 安装时可用 `--ref <commit-sha>` 固定提交。手动安装则把 `desktop/plugin.js`
复制到 `~/.hermes/desktop-plugins/token-cost-meter/plugin.js`，再重载桌面插件。

## 桌面端实拍

截图来自开发版，费率标签可能与市场版略有不同。

右侧的 **Tokens & Cost** 标签页显示当前会话的 token 明细、缓存命中率，以及费用估算采用的费率。

![Hermes 桌面端的会话面板，显示 DeepSeek Flash 用量、94% 的缓存命中率和估算来源](image/desktop-session.png)

点击状态栏的用量数字，或从左侧边栏选择 **Tokens & Cost**，即可打开账本，按时间范围查看各模型的用量。

![Hermes 桌面端的用量账本，显示时间筛选、按模型汇总的估算费用，以及导出 CSV 和复制 JSON 的按钮](image/desktop-ledger.png)

## 范围与准确性

- **是估算，不是账单** —— 按公开目录价计算；网关上报的金额优先。
- **仅限桌面端** —— CLI / TUI 的用量不会进入账本。
- **无法回溯** —— 只记录安装之后观察到的用量。
- **纯本地** —— 数据保存在插件自己的存储里，不发起网络请求。

内置费率是快照。在源码目录运行 `python3 scripts/gen-rates.py` 可以刷新。

## 许可

Apache-2.0
