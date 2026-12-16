# Security

[中文](#安全)

lolPing reads mouse and keyboard input, captures the screen when you ask the AI teammate, and talks to other computers in rooms. A bug in any of these can matter more than a usual bug, so please report it privately.

## Reporting a problem

Open a private report on the [Security tab](https://github.com/darrenprx/lolPing/security/advisories/new) (Report a vulnerability). Only the maintainer sees it. Please don't open a public issue or discussion for it.

Say what an attacker could do, the lolPing version, the operating system, and the steps to reproduce it. A first answer usually comes within a week. A fix ships in the next release, and the report is published after that, with credit if you want it.

## Supported versions

Only the latest release gets fixes. lolPing on Windows and macOS updates itself (Settings → App → About); the Linux packages and the portable Windows build are updated by hand from the [releases page](https://github.com/darrenprx/lolPing/releases/latest).

## What counts

For example: input from other apps that lolPing records or sends anywhere, a room member who can read or forge another member's messages, a way to make the AI teammate act without your consent, keys or history readable by other programs, or an update that installs something unverified. The README's privacy notes describe what lolPing is meant to send and to whom.

Problems in the AI providers, coding agents or public Nostr relays themselves belong to those projects.

---

## 安全

lolPing 会读取鼠标和键盘输入，在你向 AI 队友提问时截取屏幕，并在房间里和其他电脑通信。这些地方的 bug 比一般的 bug 影响更大，所以请私下报告。

### 报告问题

在 [Security 页面](https://github.com/darrenprx/lolPing/security/advisories/new)（Report a vulnerability）提交私密报告，只有维护者能看到。请不要为此开公开的 issue 或 discussion。

请写明攻击者能做什么、lolPing 版本、操作系统和复现步骤。通常一周内会有第一次回复。修复会随下一个版本发布，之后再公开这份报告；如果你愿意，会写上你的名字。

### 支持的版本

只有最新版本会得到修复。Windows 和 macOS 上的 lolPing 会自己更新（设置 → 应用 → 关于）；Linux 安装包和 Windows 便携版请到[发布页](https://github.com/darrenprx/lolPing/releases/latest)手动更新。

### 哪些算安全问题

例如：lolPing 记录或发送了其他程序的输入；房间成员能读取或伪造别人的消息；能让 AI 队友在你没同意的情况下操作；密钥或历史能被其他程序读到；更新安装了未经校验的内容。README 的隐私说明写了 lolPing 应该发送什么、发给谁。

AI 服务商、编程代理或公共 Nostr 中继本身的问题，请报告给对应的项目。
