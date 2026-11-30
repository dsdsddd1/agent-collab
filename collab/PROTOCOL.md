# agent-collab/1 协作协议

本协议规定多个桌面端编程 Agent（Claude Code、Codex、Gemini CLI、Antigravity、Cursor 等）怎样在同一个文件夹里，用 git 工作树合作开发同一个仓库，而不把文件弄乱。

它们之间不能直接通信，唯一的共同能力是读写文件和运行命令。所以协作全部落在文件上：文件放在哪、格式是什么、谁能写哪个文件、什么时候写，都在这里规定。`collab/cli.mjs` 是本协议的参考实现，按它写文件就自动符合协议；`collab check` 负责查出任何不符合的地方。

本文件里的「必须」「不得」是硬性规定，`check` 能查的都会查。

---

## 1. 两种模式

| | 主控模式 `lead` | 讨论模式 `peer` |
| --- | --- | --- |
| 谁定方案 | 主控，可以先开讨论听意见 | 全体讨论，按规则自动得出结论；定不下来交给人 |
| 谁建任务 | 主控（或人） | 任何成员，但必须依据一个已有结论（人不受限） |
| 谁领任务 | 主控指派（`claim --for`） | 成员自己领，先到先得 |
| 谁审查 | 主控（或人） | 做任务以外的成员，至少 `peer_reviews` 位批准 |
| 谁合并 | 主控（或人） | 做任务的人自己（或人） |

人（编号 `human`）始终在所有成员之上：可以做任何成员能做的事，可以替任何讨论拍板，可以解除残留的合并锁。

## 2. 团队文件夹

```
<团队文件夹>/
├─ AGENTS.md        协作规则，由 init 按本队设置生成。各家 Agent 开工必读
├─ CLAUDE.md        只有一行 @AGENTS.md（让 Claude Code 自动读到规则）
├─ GEMINI.md        只有一行 @AGENTS.md（让 Gemini CLI 自动读到规则）
├─ collab/          协作工具和本协议，由 init 复制进来，不得修改
├─ main/            主工作区：git 仓库本体，在主分支上。只有 merge 命令能改它
├─ work/
│  └─ T-001/        任务工作树，分支 collab/T-001。只有领取人能改
└─ board/           协作板：任务、讨论、锁。不进 git
   ├─ team.json
   ├─ tasks/T-001/
   │  ├─ task.json
   │  ├─ claim.json
   │  ├─ progress.json
   │  ├─ review-<审查人>.json
   │  ├─ merged.json
   │  └─ notes/<时间>-<编号>.md
   ├─ topics/D-001/
   │  ├─ topic.json
   │  ├─ r01-<编号>.md
   │  └─ decision.json
   ├─ locks/merge.json
   └─ drafts/<编号>/  各成员自己的草稿区
```

规定：

1. 所有成员必须把**团队文件夹**当作工作区打开。这样各家工具的沙箱（只允许写工作区）都能写到 `board/`、`work/` 和仓库的 `.git`。
2. 不得使用各家 Agent 自带的工作树或分支功能；工作树一律由 `claim` 建、由 `merge`/`task cancel` 删。
3. 团队文件夹顶层只允许上图列出的条目，外加以 `.` 开头的工具设置目录（如 `.claude/`、`.codex/`、`.cursor/`）和系统文件（`.DS_Store`、`Thumbs.db`、`desktop.ini`）。
4. `board/` 里只允许上图列出的文件；`work/` 里只允许已领取、未合并的任务的工作树。多出来的任何东西 `check` 都报错。
5. `board/drafts/<编号>/` 是该成员自己的草稿区，里面放什么都行，只有本人能写，用完删掉。用 `--file` 把自己草稿区里的文件交给命令时，命令成功后会删掉它。
6. 仓库从哪来：`init --repo <路径或网址>` 会把它克隆到 `main/`；不给就新建空仓库。原仓库不会被改动；团队做完后由人把 `main/` 的主分支拉回或推送出去。
7. 团队文件夹在有任务进行时不得移动（git 工作树记录的是绝对路径）。

## 3. 身份

1. 成员编号：小写字母开头，小写字母、数字、连字符，2 到 32 位，例如 `claude-1`、`codex-1`、`gemini-1`。`human`、`all`、`majority`、`consensus` 是保留字。
2. 每个会话开工时由人告诉它自己的编号（`collab prompt <编号>` 生成开工提示）。之后它运行的每条写命令都必须带 `--me <编号>`，只能用自己的编号。
3. 人用 `--me human`。
4. 每个任务工作树里，git 提交作者自动设为领取人（`<编号> <编号@agents.invalid>`），谁写的代码一目了然。

## 4. 写文件的三条铁律

1. **一个文件只有一个写入人。** 见第 5 节文件表。不得写别人的文件，不得改别人的工作树和分支。
2. **只建不改的文件用排他新建。** 文件已存在说明别人先到了：重新读状态，不得覆盖。
3. **可改的文件整份替换。** 先写到同一目录下的临时文件 `.<文件名>.<随机>.tmp`，再改名覆盖，读的人永远看不到写了一半的内容。

建任务和开议题时，先排他新建编号目录（`board/tasks/T-005/`）占住编号，再排他新建里面的 `task.json` 或 `topic.json`。目录已存在说明别人同时在用这个号，换下一个号。

用 `collab` 命令写，自动满足这三条。不能运行 node 的 Agent 手写文件时同样必须遵守，并请别的成员或人代跑 `check`。

## 5. 文件表

| 文件 | 谁写 | 写法 | 格式 |
| --- | --- | --- | --- |
| `board/team.json` | init；之后只有人 | 可改 | `schemas/team.schema.json` |
| `board/tasks/<T>/task.json` | 建任务的人（`created_by`）；人 | 可改 | `task.schema.json` |
| `board/tasks/<T>/claim.json` | 主控模式：主控或人；讨论模式：领取人本人或人 | 只建 | `claim.schema.json` |
| `board/tasks/<T>/progress.json` | 领取人 | 可改 | `progress.schema.json` |
| `board/tasks/<T>/review-<审查人>.json` | 审查人本人 | 可改 | `review.schema.json` |
| `board/tasks/<T>/merged.json` | 合并人 | 只建 | `merged.schema.json` |
| `board/tasks/<T>/notes/<时间>-<编号>.md` | 文件名里的编号 | 只建 | 文件头 `note.schema.json` |
| `board/topics/<D>/topic.json` | 发起人 | 只建 | `topic.schema.json` |
| `board/topics/<D>/r<轮>-<编号>.md` | 文件名里的编号 | 只建 | 文件头 `message.schema.json` |
| `board/topics/<D>/decision.json` | 达成一致时自动写；否则拍板的人 | 只建 | `decision.schema.json` |
| `board/locks/merge.json` | 正在合并的人 | 只建，合并结束删掉 | `lock.schema.json` |

格式细节：

- JSON 文件：UTF-8，两格缩进，末尾换行（排版不同 `check` 只提醒）。时间一律是 UTC，形如 `2026-11-30T08:15:00.123Z`。
- 任务号 `T-001`、议题号 `D-001`：三位起，按已有最大号加一。
- 留言文件名 `<时间>-<编号>.md`，时间形如 `20261130T081500123Z`（UTC，精确到毫秒）。
- 发言文件名 `r<两位轮次>-<编号>.md`，例如 `r01-codex-1.md`。
- Markdown 文件（留言、发言）以文件头开始：第一行 `---`，然后每行一个 `key: value`，再一行 `---`，下面是正文。例如：

  ```
  ---
  stance: support
  on: r01-codex-1
  ---
  同意用 SQLite，理由是……
  ```

## 6. git 规则

1. 一个任务 = 一个分支 `collab/<任务号>` = 一个工作树 `work/<任务号>/`，在领取时从主分支最新提交拉出。
2. 在自己的工作树里：只改任务卡 `paths` 允许的文件；勤提交；需要主分支的新改动时运行 `git merge <主分支>`。不得使用 stash、rebase、reset、push、`--force`；不得切换分支；不得碰别的分支和工作树。
3. 依赖和构建产物（`node_modules/`、`dist/` 等）可以在自己的工作树里生成，但必须被项目的 `.gitignore` 忽略；没被忽略的文件会被当成越界改动。工作树里没有 `main/` 里那些不进 git 的配置（如 `.env`），需要时自己从 `main/` 复制一份到工作树（它被忽略，不算改动），不得在工作树之间建链接。
4. `main/` 只由 `merge` 改动。合并时持合并锁，用 `git merge --no-ff --no-commit` 合入，检查命令在合入后的完整代码上通过才提交（两个任务各自没问题、合在一起才出错的情况在这里拦住）；有冲突或检查不通过就撤销这次合并，`main/` 回到合并前的样子。
5. 合并后命令删除该任务的工作树和分支，只用 git 的安全删除（工作树有未提交内容、分支有未合并提交时 git 会拒绝），绝不强删。
6. 推送到远端只由人做。

## 7. 任务状态

任务状态不单独存，由文件推出来（`status`、`next`、`check` 用同一套规则）：

| 状态 | 条件 |
| --- | --- |
| `cancelled` 已取消 | `task.json` 的 `status` 是 `cancelled` |
| `merged` 已合并 | 有 `merged.json` |
| `open` 待领取 | 没有 `claim.json`。依赖的任务没全部合并时不能领取 |
| `working` 进行中 | 已领取，没有 `progress.json`，或 `state` 是 `working`，或 `state` 是 `ready` 但分支后来又有了新提交 |
| `blocked` 卡住 | `progress.json` 的 `state` 是 `blocked` |
| `ready` 待审查 | `state` 是 `ready`，`head` 等于分支当前提交，还没有足够的批准 |
| `changes` 要修改 | 同上，且有效审查里有人要求修改 |
| `approved` 可合并 | 同上，且批准够了 |

有效审查：`head` 等于分支当前提交的审查意见。分支有了新提交，旧意见自动作废。

- 主控模式：只有主控和人的审查算数。主控或人的有效审查是 `changes` 就是要修改；是 `approve` 就可合并。
- 讨论模式：领取人以外的成员和人的审查算数。有任何一条有效的 `changes` 就是要修改；否则有效 `approve` 达到 `peer_reviews` 条（人的一条批准直接够数）就可合并。

## 8. 主控模式流程

1. 人：`init <团队文件夹> --mode lead --lead claude-1 --members claude-1,codex-1,gemini-1 [--repo …] [--check "npm test"]`。
2. 人：用 `prompt <编号>` 给每个成员生成开工提示，分别打开各家 Agent，工作区选团队文件夹，粘贴提示。
3. 主控：读需求和代码，用 `task add` 拆任务。每个任务写清目标、`paths`、验收标准、依赖；不同任务的 `paths` 不要重叠。然后 `claim <T> --for <成员>` 指派。
4. 成员：`next` → 在 `work/<T>/` 里做 → 提交 → `progress <T> --state ready --summary …`。卡住就 `note --kind question` + `progress --state blocked`，然后 `wait`。
5. 主控：`next` 会依次提示回答提问、审查、合并。审查看 `git -C main diff <主分支>...collab/<T>`，`review --verdict approve` 或 `changes`（写清要改什么）。批准后 `merge`。
6. 设计上拿不准的，主控 `topic open`（拍板人默认是主控），成员按轮发言，主控 `decide`。
7. 全部合并后，人从 `main/` 取走结果。

## 9. 讨论模式流程

1. 人：`init <团队文件夹> --mode peer --members claude-1,codex-1,gemini-1 [--peer-reviews 1] …`，同样用 `prompt` 开工。
2. 任何成员或人：`topic open --title … --question …` 开议题。默认全体成员参加、最多 3 轮、拍板规则 `all`。
3. **第 1 轮**：每人独立写一份方案（`stance: propose`），或 `pass`。自己写完之前不得读别人第 1 轮的发言，避免被带偏。
4. **第 2 轮起**：上一轮所有参与者都发完，下一轮才开始。每人每轮只能发一条：
   - `support --on <方案号>`：支持；
   - `object --on <方案号>`：反对，正文必须写理由和改法；
   - `propose [--on <方案号>]`：新方案，或对某个方案的修订版；
   - `pass`：这轮弃权。

   方案号就是提出它的那条发言的文件名，例如 `r01-codex-1`。`--on` 只能指向更早轮次里的方案。
5. **每轮结束自动算结论**（拍板规则是 `all` 或 `majority` 时）：
   - `all`：本轮每个参与者都 `support` 同一个方案；
   - `majority`：本轮超过半数参与者 `support` 同一个方案，并且本轮没有人 `object` 这个方案。

   达成就自动写 `decision.json`。最后一轮结束还没达成，就等人拍板（`decide --me human`）。拍板规则是某个成员时，由他在任何一轮结束后拍板。
6. 有了结论，任何成员按结论 `task add --source <议题号>` 建任务，`paths` 互不重叠。
7. 成员自己 `claim <T>` 领取，先到先得；手上有进行中、卡住或要修改的任务时不能再领。
8. 做完交付同主控模式。其他成员 `review`；有效批准够 `peer_reviews` 条、且没有有效的修改意见后，由领取人自己 `merge`。

## 10. 轮到谁

- `next --me <编号>` 按顺序列出这个人现在该做的事：回答提问 → 合并 → 审查 → 按意见修改 → 拍板 → 发言 → 继续做手上的任务 → 领取或指派任务。每件事都附上要运行的命令。没有就输出「暂无待办」。
- `next --me human` 只列发给人的提问和交给人拍板的讨论；审查、合并等留给成员。
- `wait --me <编号> [--timeout 秒]` 每 3 秒看一次 next，有事就输出并返回 0；到时间（默认 240 秒）还没有就返回 2。Agent 没事时就跑它，跑之前把命令超时设得比它长。
- 人用 `status` 看全队：每个任务的状态、谁在做、在等谁，每个讨论进行到第几轮、在等谁发言。

## 11. 检查（`check`）

`check` 只读，不改任何文件。发现错误返回 1，只有提醒或全部正常返回 0。它检查：

1. 团队文件夹顶层、`board/`、`work/` 里没有多余的东西；没有残留的临时文件。
2. 每个 JSON 文件和每个 Markdown 文件头都符合 `collab/schemas/` 里的格式。
3. 文件之间对得上：目录名和里面的编号一致；领取人、审查人、发言人都是成员；依赖、来源、方案号都存在；文件名里的编号和角色权限相符（例如主控模式里只有主控和人能指派和审查）；发言的轮次顺序合法。
4. `main/` 在主分支上且没有未提交的改动（有人正在合并时除外）。
5. `git worktree list` 和 `work/` 目录、已领取未合并的任务一一对应；每个工作树在自己的任务分支上。
6. 每个进行中的任务，改动过的文件（已提交、未提交、未跟踪）全部在任务卡 `paths` 范围内。
7. 合并锁存在超过 30 分钟时提醒：确认没人在合并后由人运行 `unlock --me human`。持锁进程已经不在的锁是残留，提醒下一次 merge 会自动清掉。
8. 已合并或已取消的任务还留着工作树或分支时提醒：重新运行一次 `merge <T>` 或 `task cancel <T>` 会再试着清理。

## 12. 命令

运行方式：在团队文件夹里 `node collab/cli.mjs <命令> [参数]`。命令根据 `cli.mjs` 自己所在的位置找到团队文件夹，所以在任何目录运行都一样；也可以用 `--team <目录>` 指定。

通用参数：`--me <编号>`（除 `init`、`status`、`check`、`prompt` 外都必须带）、`--json`（`next`、`status`、`check` 输出 JSON）。

返回码：0 成功；1 被拒绝或出错（错误信息会写明原因和怎么做）；2 `wait` 到时间仍无事可做。

| 命令 | 谁能用 | 做什么、什么时候拒绝 |
| --- | --- | --- |
| `init <目录> --mode lead\|peer --members a,b[,c…] [--lead a] [--repo <路径或网址>] [--branch <主分支>] [--check "<命令>"] [--peer-reviews N]` | 人 | 目录必须不存在或为空。建好第 2 节的结构，克隆或新建仓库（源仓库有未提交的改动时提醒：这些改动不会带进团队），复制工具，生成 AGENTS.md 等，打印每个成员的开工提示。仓库打开 `extensions.worktreeConfig`（每个工作树单独设提交作者），在 Windows 上打开 `core.longpaths`。主控模式必须给 `--lead`，且主控自动算成员。`--peer-reviews` 默认讨论模式 1、主控模式 0 |
| `prompt [编号]` | 人 | 打印开工提示，不给编号就打印全部 |
| `status [--json]` | 任何人 | 全队概览 |
| `next --me X [--json]` | 任何人 | 见第 10 节 |
| `wait --me X [--timeout 秒]` | 任何人 | 见第 10 节 |
| `check [--json]` | 任何人 | 见第 11 节 |
| `task add --me X --title … --goal … --paths p1,p2 --accept "…" [--accept "…"] [--after T-001,T-002] [--source D-001]` | 主控模式：主控、人；讨论模式：成员、人 | 讨论模式成员必须给 `--source`，且该议题已有结论。`--after` 的任务必须存在。`paths` 和进行中任务重叠时提醒，不拒绝 |
| `task edit <T> --me X [--title] [--goal] [--paths] [--accept…] [--after]` | 建任务的人、人 | 已合并或已取消的任务不能改。给了 `--accept` 就整组替换 |
| `task cancel <T> --me X` | 建任务的人、主控、人 | 已合并的不能取消。标为取消；有工作树就安全删除，删不掉（有未提交内容，或文件被别的程序占用）时说明原因，处理后再运行一次；分支保留，内容不丢 |
| `claim <T> --me X [--for Y]` | 主控模式：主控或人，必须 `--for`；讨论模式：成员给自己领（不带 `--for`），人可以 `--for` | 任务必须是待领取、未取消，依赖全部已合并。讨论模式下手上有进行中、卡住或要修改的任务时不能再领（已交付等审查的不算）。排他新建 `claim.json`，再建分支和工作树；建工作树失败就删掉 `claim.json` 并报错 |
| `progress <T> --me X --state working\|blocked\|ready [--summary …]` | 领取人 | `blocked` 必须写 `--summary`。`ready` 必须写 `--summary`，并且：工作树没有未提交或未跟踪的文件；当前在任务分支上；比主分支至少多一个提交；改动全部在 `paths` 内；检查命令（如果有）在工作树里通过。通过后记下当前提交 |
| `note <T> --me X --kind question\|answer\|info [--to Y] (文字 \| --file 文件)` | 任何成员、人 | 不写 `--to` 时，主控模式发给主控，讨论模式发给建任务的人 |
| `review <T> --me X --verdict approve\|changes [--notes … \| --file 文件]` | 主控模式：主控、人；讨论模式：领取人以外的成员、人 | 任务必须处于已交付且分支没有新提交（待审查、要修改、可合并）。`changes` 必须写明要改什么。记下审查的是哪个提交 |
| `merge <T> --me X` | 主控模式：主控、人；讨论模式：领取人、人 | 对已合并的任务再运行一次，只重试删除工作树和分支。合并成功但工作树删不掉（比如文件被别的程序占用）时只提醒，不算失败。否则任务必须可合并、依赖全部已合并、任务工作树干净。拿合并锁（别人在合并就拒绝，稍后再试；锁里记的进程已经不在了，说明上次合并被中途打断：先在 `main/` 撤销没完成的合并，再删掉残留的锁，接着往下做）→ 确认 `main/` 在主分支上且干净 → `git merge --no-ff --no-commit` → 跑检查命令 → 提交（提交人是合并人）→ 写 `merged.json` → 删工作树和分支 → 放锁。冲突或检查不通过：撤销合并、放锁；合并人不是领取人时，以合并人身份写一条 `changes` 审查意见，说明冲突的文件或检查输出，让领取人在工作树里 `git merge <主分支>` 解决后重新交付 |
| `topic open --me X --title … --question … [--participants a,b] [--rounds 3] [--decider all\|majority\|<编号>\|human] [--context …]` | 任何成员、人 | 参与者默认全体成员，至少 2 人。拍板人默认：主控模式是主控，讨论模式是 `all` |
| `say <D> --me X --stance propose\|support\|object\|pass [--on <方案号>] (文字 \| --file 文件)` | 参与者 | 已有结论、轮数用完、本轮已发过、上一轮还没发完时拒绝。第 1 轮只能 `propose` 或 `pass`。`propose`、`object` 必须有正文。`--on` 必须指向更早轮次里的方案。发完如果本轮结束且拍板规则是 `all`/`majority`，就计算结论 |
| `decide <D> --me X [--proposal <方案号>] [--summary …]` | 该议题的拍板人、人 | 已有结论时拒绝。成员拍板人必须等至少一轮结束。`--proposal` 和 `--summary` 至少给一个 |
| `unlock --me human` | 人 | 删除合并锁，并撤销 `main/` 里没完成的合并。不管持锁进程在不在都会解，所以先用 `status` 确认没人真的在合并 |

`--file` 读取文件内容作为正文。文件在 `board/drafts/<X>/` 里时，命令成功后删除它。
