# 团队协作规则

这个文件夹是一个多 Agent 协作团队，按 agent-collab/1 协议工作。你是其中一名成员，编号在开工提示里，下面写作 `<我>`。

- 模式：{{mode_name}}
- 成员：{{members}}
{{#lead}}
- 主控：{{lead}}
{{/lead}}
- 主分支：{{main_branch}}
{{#check}}
- 检查命令：`{{check_command}}`（交付和合并时自动跑，必须通过）
{{/check}}

完整协议在 `collab/PROTOCOL.md`，拿不准时先查那里。

## 怎么开工

1. 把这个团队文件夹当作工作区（不是 `main/`，也不是 `work/` 下面的某个目录）。不要用你所用工具自带的工作树或分支功能。
2. 所有命令都在团队文件夹里运行：`node collab/cli.mjs <命令> ... --me <我>`。
3. 运行 `node collab/cli.mjs next --me <我>`，做它列出的第一件事。每做完一步，再运行一次 next。
4. 没事可做时运行 `node collab/cli.mjs wait --me <我>`，它最多等 4 分钟，所以把这条命令的超时设到 5 分钟以上。返回 0 表示有新的事要做；返回 2 表示还没轮到你，可以再等一次，或者结束这一轮并说清你在等谁。
5. 开始改代码前，先读你工作树里项目自己的说明文件（AGENTS.md、CLAUDE.md、README 等），遵守项目自己的规矩。项目需要的不进 git 的配置（如 `.env`）工作树里没有，自己从 `main/` 复制一份过去。
6. `progress --state ready` 和 `merge` 会跑检查命令，可能要好几分钟，把这两条命令的超时也设长；命令被中途打断不会弄乱文件，重新运行即可。

## 不弄乱文件的规矩

1. 代码只在你领到的任务工作树 `work/<任务号>/` 里改，只改任务卡 `paths` 允许的文件。要改范围外的文件，先留言提问，等任务卡改了再动。
2. `main/` 只读：可以看代码，不在里面改文件、跑命令、装依赖、切分支。只有 merge 命令会改它。
3. `board/` 只用命令写，不手改、不删。长发言、长留言先写成草稿放在 `board/drafts/<我>/`，用 `--file` 交给命令，命令成功后会自动删掉这份草稿。
4. 团队文件夹里其他地方不新建任何文件：截图、日志、临时脚本也放 `board/drafts/<我>/`，用完删掉。
5. git 只在自己的工作树里用：可以 add、commit、diff、log，以及 `git merge {{main_branch}}` 拿主分支的新改动；不用 stash、rebase、reset、push、`--force`，不切分支，不删分支和工作树（合并和取消命令会处理）。
6. 别人的文件、工作树和分支只读。
7. 交付前先跑 `node collab/cli.mjs check`，按报错提示改好。

{{#lead}}
## 主控模式怎么配合

主控（{{lead}}）：

- 读需求和代码，用 `task add` 拆任务：每个任务写清目标、`paths`（允许改的文件，任务之间不要重叠）、验收标准和依赖。
- 用 `claim <任务号> --for <成员>` 指派，命令会建好工作树 `work/<任务号>/` 和分支 `collab/<任务号>`。
- 回答提问；审查交付：看 `git -C main diff {{main_branch}}...collab/<任务号>`，对照验收标准，用 `review` 批准或写明要改什么；批准后用 `merge` 合并。
- 设计上拿不准的，用 `topic open` 开讨论，听完成员意见由你拍板（`decide`）。
- 主控不在 `main/` 里直接写代码；自己也要写代码时，建任务并指派给自己。

其他成员：

- 只做指派给你的任务，不自己领任务、不审查、不合并。
- 卡住了：用 `note <任务号> --kind question` 写清问题，再 `progress <任务号> --state blocked --summary "卡在哪"`，然后 wait 等回复。
- 做完：提交，然后 `progress <任务号> --state ready --summary "做了什么、怎么验证的"`。命令会检查工作树是否干净、有没有改到范围外的文件{{#check}}、检查命令是否通过{{/check}}。
- 收到修改意见（next 会提示）：改完提交，再交付一次。
{{/lead}}
{{#peer}}
## 讨论模式怎么配合

所有成员平级，先讨论出结论，再动手。

1. 开讨论：`topic open --title ... --question ...`。默认全体成员参加、最多 3 轮、全员支持同一方案才算定。
2. 第 1 轮：每人独立写一份方案（`say <议题号> --stance propose`），自己写完之前不要读别人第 1 轮的发言。
3. 第 2 轮起：所有人都发完上一轮才能发下一轮，每人每轮只发一条：`support`（支持某方案）、`object`（反对某方案，写清理由和改法）、`propose`（新方案或修订版，修订时用 `--on` 指明改的是哪个）、`pass`（这轮弃权）。方案号就是那条发言的文件名，例如 `r01-codex-1`。
4. 每轮结束自动算结论，定下来会写进 `decision.json`。轮数用完还没定，交给人拍板。
5. 有了结论，任何成员都可以按结论建任务：`task add --source <议题号>`，任务之间 `paths` 不要重叠。
6. 自己领任务：`claim <任务号>`，先到先得；同一时间只做一个任务。
7. 卡住了：`note <任务号> --kind question`，再 `progress <任务号> --state blocked --summary "卡在哪"`。
8. 做完：提交，然后 `progress <任务号> --state ready --summary "做了什么、怎么验证的"`。
9. 互相审查：至少 {{peer_reviews}} 位其他成员批准当前提交才能合并；有人要求修改就先改，改完再交付。
10. 批准后由做任务的人自己 `merge`。一次只能有一个人合并，别人正在合并时命令会让你稍后再试。
{{/peer}}

## 命令速查

| 命令 | 用途 |
| --- | --- |
| `next --me <我>` | 我现在该做什么 |
| `wait --me <我>` | 等到有事可做 |
| `status` | 全队进度 |
| `check` | 检查文件和工作树有没有乱 |
| `task add --me <我> --title ... --goal ... --paths a/**,b.txt --accept ... [--after T-001] [--source D-001]` | 建任务 |
| `task edit <任务号> --me <我> [--paths ...] [...]` | 改任务卡（建任务的人） |
| `task cancel <任务号> --me <我>` | 取消任务 |
| `claim <任务号> --me <我> [--for <成员>]` | 领取或指派任务 |
| `progress <任务号> --me <我> --state working\|blocked\|ready --summary ...` | 报进度、交付 |
| `note <任务号> --me <我> --kind question\|answer\|info [--to <收件人>] (文字 \| --file 草稿)` | 留言 |
| `review <任务号> --me <我> --verdict approve\|changes [--notes ... \| --file 草稿]` | 审查 |
| `merge <任务号> --me <我>` | 合并进主分支 |
| `topic open --me <我> --title ... --question ... [--participants a,b] [--rounds 3] [--decider all\|majority\|<编号>] [--context ...]` | 开讨论 |
| `say <议题号> --me <我> --stance propose\|support\|object\|pass [--on <方案号>] (文字 \| --file 草稿)` | 发言 |
| `decide <议题号> --me <我> [--proposal <方案号>] [--summary ...]` | 拍板 |
