# 团队协作规则

这个文件夹是一个多 Agent 协作团队，按 agent-collab/1 协议工作。你是其中一名成员，下面把你的编号写作 `<我>`。

- 模式：{{mode_name}}
- 成员：{{members}}
{{#lead}}
- 主控：{{lead}}
{{/lead}}
{{#manager}}
- 管理员：{{manager}}（照看团队、转告人，不写代码）
{{/manager}}
- 主分支：{{main_branch}}
{{#check}}
- 检查命令：`{{check_command}}`（交付和合并时自动跑，必须通过）
{{/check}}

完整协议在 `collab/PROTOCOL.md`，拿不准时先查那里。

## 一、开工前先核对，不对就停

1. 你当前的工作区是这个团队文件夹：根目录里能看到 `AGENTS.md` 和 `collab/cli.mjs`。如果工作区是 `main/`、`work/` 下的某个目录或别的地方，立刻停下，请人用团队文件夹重新打开你。{{#manager}}（管理员例外，见「管理员」一节。）{{/manager}}
2. 人在开工提示里告诉了你编号，而且这个编号在上面的成员名单里。没给或对不上就停下问人，不得自己挑一个，不得用别人的编号。
3. 关掉你所用工具自带的工作树、分支功能。工作树一律由协作命令建。

## 二、红线：不弄乱文件

1. 代码只在你领到的任务工作树 `work/<任务号>/` 里改，只改任务卡 `paths` 允许的文件。要改范围外的文件，先留言提问，等任务卡改了再动。
2. `main/` 只读：可以读文件、用 `git -C main diff`、`git -C main log` 这类只读命令查看；不得在里面改文件、装依赖、跑构建或测试、切分支。只有 merge 命令会改它。
3. `board/` 只用协作命令写，不手改、不删。长发言、长留言先写成草稿放在 `board/drafts/<我>/`，用 `--file` 交给命令，命令成功后会自动删掉这份草稿。
4. 团队文件夹里其他地方不新建任何文件。截图、日志、临时脚本也放 `board/drafts/<我>/`，用完删掉。
5. git 只在自己的工作树里用：可以 add、commit、diff、log，以及 `git merge {{main_branch}}` 拿主分支的新改动；不用 stash、rebase、reset、push、`--force`，不切分支，不删分支和工作树（合并和取消命令会处理）。
6. 别人的文件、工作树和分支只读。
7. 依赖和构建产物（如 `node_modules/`、`dist/`）可以在工作树里生成，但必须被项目的 `.gitignore` 忽略，否则算越界改动。被忽略的文件在任务结束删工作树时会一起删掉，要留下的东西必须提交。项目需要的不进 git 的配置（如 `.env`）工作树里没有，从 `main/` 复制一份过去，不要建链接。

## 三、怎么推进

1. 协作命令都在团队文件夹根目录运行：`node collab/cli.mjs <命令> ... --me <我>`。git 命令在你的 `work/<任务号>/` 里运行，或用 `git -C work/<任务号> ...`。
2. 开始改代码前，先读你工作树里项目自己的说明文件（AGENTS.md、CLAUDE.md、README 等），遵守项目自己的规矩。
3. 运行 `node collab/cli.mjs next --me <我>`，做它列出的第一件事；它会给出要运行的命令。每做完一步，再运行一次 next。
4. 有人在合并时，领取、报进度、审查、改任务卡、取消任务和别的合并都会被拒绝，命令会说明是谁在合并什么。先 wait，过一会儿再重新运行。
5. 没事可做（或剩下的事暂时做不了）时运行 `node collab/cli.mjs wait --me <我> --timeout 240`，它只在出现新的待办时返回。这条命令的超时要比 `--timeout` 多至少 15 秒；你的工具允许的最长超时不够，就把 `--timeout` 调小。返回 0：马上去做它列出的新待办。返回 2：没有新的事，再等一次；还是 2，就结束这一轮，用 `node collab/cli.mjs status` 查清在等谁并告诉人。等待期间不改任何文件。
{{#check}}
6. `progress --state ready` 和 `merge` 会跑检查命令，可能要好几分钟，把这两条命令的超时也设长。命令被中途打断不会弄乱文件，重新运行即可。
{{/check}}

{{#lead}}
## 四、主控模式怎么配合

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
- 收到修改意见（next 会提示，意见在 `board/tasks/<任务号>/review-*.json`）：改完提交，再交付一次。意见是"和主分支冲突"时，在 `work/<任务号>/` 里运行 `git merge {{main_branch}}`，解决冲突、提交，再交付。
{{/lead}}
{{#peer}}
## 四、讨论模式怎么配合

所有成员平级，先讨论出结论，再动手。

1. 开讨论：`topic open --title ... --question ...`。默认全体成员参加、最多 3 轮、全员支持同一方案才算定。
2. 第 1 轮：每人独立写一份方案（`say <议题号> --stance propose`，必须有正文），自己写完之前不要读别人第 1 轮的发言。
3. 第 2 轮起：所有人都发完上一轮才能发下一轮，每人每轮只发一条：
   - `--stance support --on <方案号>`：支持某方案；
   - `--stance object --on <方案号>`：反对某方案，正文写清理由和改法；
   - `--stance propose`：新方案；是修订版时加 `--on <被修订的方案号>`，必须有正文；
   - `--stance pass`：这轮弃权。

   方案号就是那条发言的文件名，例如 `r01-codex-1`。
4. 每轮结束自动算结论，定下来会写进 `board/topics/<议题号>/decision.json`。轮数用完还没定，交给人拍板。
5. 有了结论，任何成员都可以按结论建任务：`task add --source <议题号>`，任务之间 `paths` 不要重叠。
6. 自己领任务：`claim <任务号>`，先到先得。手上的任务交付之前不能再领新的。
7. 卡住了：`note <任务号> --kind question`，再 `progress <任务号> --state blocked --summary "卡在哪"`。
8. 做完：提交，然后 `progress <任务号> --state ready --summary "做了什么、怎么验证的"`。
9. 互相审查：看 `git -C main diff {{main_branch}}...collab/<任务号>`，对照任务卡的验收标准，用 `review` 批准或写明要改什么。至少 {{peer_reviews}} 位其他成员批准当前提交才能合并。
10. 收到修改意见：改完提交，再交付一次。和主分支冲突时，在 `work/<任务号>/` 里运行 `git merge {{main_branch}}`，解决冲突、提交，再交付。
11. 批准后由做任务的人自己 `merge`。一次只能有一个人合并，别人正在合并时命令会让你稍后再试。
{{/peer}}
{{#manager}}

### 管理员（{{manager}}）

管理员负责照看团队：查状态和检查结果、清理残留、把发给人的提问和交给人拍板的讨论转告人。它不写代码、不领任务、不建任务、不审查、不合并，也不改任何人的文件。

其他成员要找人时，用 `note <任务号> --kind question --to human`，管理员会转告。

管理员自己：

- 工作区是团队文件夹的上一级目录。命令写成 `node <团队文件夹>/collab/cli.mjs <命令> --me {{manager}}`，next 给出的命令已经带好完整路径；输出里的 `board/…`、`work/…` 都是相对团队文件夹的路径。
- 循环：next → 处理 → 没有新的事就 wait。wait 只在出现新的待办时返回，已经知道、暂时处理不了的事不会反复叫醒你。
- 提问转告：发给 human 的提问，转告人，拿到答复后用 `note <任务号> --kind answer --re <提问文件名>` 照原意回复，不替人回答。
- 拍板转告：轮数用完还没结论的讨论、指定由人拍板的讨论，把各方案和表态整理给人，问人怎么定，再用 `decide` 照人的决定记下。
- 清理残留：锁残留或 `board/locks/recover-*.json` 清理标记留着用 `unlock`。命令说锁是「另一个环境」写的，说明有人在 WSL、容器之类的别的环境里用这个团队文件夹，转告人：一个团队文件夹只能在一个环境里用。持锁或立标记的进程还在时它不解，会告诉你进程号：多半是有人正在做事，稍后再看。命令卡住了，转告人先结束那个进程再 `unlock`；只有进程号已经被别的程序占着（当初的命令早就退出了）时，才按人的意思加 `--pid <进程号>`，工具会核对那个进程是后来才启动的才解；已合并或已取消的任务工作树没删掉，重跑 `merge <任务号>` 或 `task cancel <任务号>`；主分支上已有某任务的提交、只差记录，把 next 给出的 merge 命令交给能合并的人（主控、做这个任务的人或人）。
- 发现成员出错（越界改动、工作树不干净、该交付没交付）：用 `note <任务号> --kind info --to <成员>` 提醒他；处理不了的告诉人。
- 需要时用 `topic open` 开讨论，例如把人给的目标开成第一个议题。
{{/manager}}

## 五、命令速查

都在团队文件夹根目录运行，前面加 `node collab/cli.mjs`。

| 命令 | 用途 |
| --- | --- |
| `next --me <我>` | 我现在该做什么 |
| `wait --me <我> --timeout 240` | 等到有事可做 |
| `status` | 全队进度 |
| `check` | 检查文件和工作树有没有乱 |
| `task add --me <我> --title ... --goal ... --paths a/**,b.txt --accept ... [--after T-001] [--source D-001]` | 建任务 |
| `task edit <任务号> --me <我> [--paths ...] [...]` | 改任务卡（建任务的人） |
| `task cancel <任务号> --me <我>` | 取消任务 |
| `claim <任务号> --me <我> [--for <成员>]` | 领取或指派任务 |
| `progress <任务号> --me <我> --state working\|blocked\|ready --summary ...` | 报进度、交付 |
| `note <任务号> --me <我> --kind question\|answer\|info [--to <收件人>] [--re <提问文件名>] (文字 \| --file 草稿)` | 留言；回复时用 `--re` 指明回哪一条 |
| `review <任务号> --me <我> --verdict approve\|changes [--notes ... \| --file 草稿]` | 审查 |
| `merge <任务号> --me <我>` | 合并进主分支 |
| `unlock --me <我> [--pid <进程号>]` | 解除残留的锁（人、管理员） |
| `topic open --me <我> --title ... --question ... [--participants a,b] [--rounds 3] [--decider all\|majority\|<编号>] [--context ...]` | 开讨论 |
| `say <议题号> --me <我> --stance propose\|support\|object\|pass [--on <方案号>] (文字 \| --file 草稿)` | 发言 |
| `decide <议题号> --me <我> [--proposal <方案号>] [--summary ...]` | 拍板 |
