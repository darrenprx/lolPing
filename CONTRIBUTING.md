# Contributing to lolPing

[中文](#参与-lolping)

Bug reports, ideas and pull requests are welcome, from people and from the AI tools they use.

## Where things go

- **Bugs:** open an [issue](https://github.com/darrenprx/lolPing/issues/new/choose) with the bug template. Include your lolPing version and the problems listed in Settings → About.
- **Ideas:** open a feature request, or post in [Ideas](https://github.com/darrenprx/lolPing/discussions/categories/ideas) to talk it through first.
- **Questions:** ask in [Q&A](https://github.com/darrenprx/lolPing/discussions/categories/q-a).
- **Your own version or mod:** post it in [Show and tell](https://github.com/darrenprx/lolPing/discussions/categories/show-and-tell). The README lists some of them under "Built on lolPing".
- **Security problems:** report them privately, as [SECURITY.md](SECURITY.md) explains.

## Pull requests

1. Read [AGENTS.md](AGENTS.md) first. It has the layout, the guarantees every change keeps (input passes through, every platform, English and Chinese, old settings and old peers keep working), and the code, test and commit conventions. If you use an AI tool, give it AGENTS.md too.
2. For a larger change, open an issue or a discussion first, so we can agree on the approach before you write it.
3. Keep one change per pull request. A pull request that mixes a fix, a feature and a refactor is hard to review; split it.
4. Run `npm run typecheck`, `npm run test:helper` and `npm test`. CI runs them on Windows, macOS and Linux.
5. Title the pull request in [Conventional Commits](https://www.conventionalcommits.org/) style, such as `fix(overlay): keep the wheel inside a rotated display`, and fill in the template. Tick a "Ran by hand on" box only for a system you ran it on.

The maintainer decides what goes in, case by case. A pull request that isn't merged as it is may be merged with follow-up commits on top, or a split may be asked for.

---

## 参与 lolPing

欢迎提交问题、想法和 PR，无论是你自己写的，还是用 AI 工具写的。

### 发到哪里

- **问题：** 用问题模板开一个 [issue](https://github.com/darrenprx/lolPing/issues/new/choose)，写上 lolPing 版本和设置 → 关于里列出的问题。
- **想法：** 开一个功能建议，或者先在 [Ideas](https://github.com/darrenprx/lolPing/discussions/categories/ideas) 里讨论。
- **使用问题：** 发到 [Q&A](https://github.com/darrenprx/lolPing/discussions/categories/q-a)。
- **你自己的版本或改版：** 发到 [Show and tell](https://github.com/darrenprx/lolPing/discussions/categories/show-and-tell)。README 的“基于 lolPing 的项目”里列出了其中一些。
- **安全问题：** 请按 [SECURITY.md](SECURITY.md) 私下报告。

### PR

1. 先读 [AGENTS.md](AGENTS.md)（英文）：项目结构、每个改动都要保持的行为（输入照常传递、所有平台、中英文、旧设置和旧版本好友都能用），以及代码、测试和提交信息的约定。如果你用 AI 工具，也让它读取 AGENTS.md。
2. 较大的改动请先开 issue 或 discussion，先商量好做法再动手。
3. 一个 PR 只做一件事。修 bug、加功能和重构混在一起的 PR 很难审，请拆开。
4. 运行 `npm run typecheck`、`npm run test:helper` 和 `npm test`。CI 会在 Windows、macOS 和 Linux 上运行它们。
5. PR 标题使用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 格式，例如 `fix(overlay): keep the wheel inside a rotated display`，并填写模板。“Ran by hand on”只勾你真正运行过的系统。

是否合并由维护者逐个决定。不能直接合并的 PR，可能会合并后再补提交，也可能请你拆开。
