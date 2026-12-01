# agent-collab

让几个桌面端编程 Agent（Claude Code、Codex、Gemini CLI、Antigravity、Cursor 等）在同一个文件夹里合作开发同一个仓库，而且不把文件弄乱。

有两种合作方式：

- **主控模式**：一个 Agent 当主控，负责拆任务、指派、审查、合并；其他 Agent 只做分到自己手上的任务。
- **讨论模式**：大家平级。先按轮次讨论，全员同意（或按你定的规则）才算定下来；然后各自领任务，互相审查，做的人自己合并。

## 怎么做到不乱

- 每个任务有一份独立的代码目录和分支（git 工作树），只有领到任务的 Agent 能改，而且只能改任务卡上允许的那些文件，越界交不上去。
- 主分支只有合并命令能动：一次只合并一个，先在后台算好合并结果、在临时目录里跑检查，都通过了才把主分支往前推；有冲突或检查不过，主分支一点都不动。每个任务在主分支上是一个提交，只含审查通过的最终内容。
- 任务、进度、审查、讨论这些协作记录放在仓库外面，每个文件只有一个人写，谁也覆盖不了谁。
- `check` 一条命令查出多余的文件、越界的改动、格式不对的记录和没清理干净的工作树。
- 你原来的仓库不会被动到：团队在自己的副本里干活，做完由你决定要不要拿回去。

## 需要什么

Node.js 20 以上，git 2.38 以上。Windows、macOS、Linux 都可以。日常使用不用装任何依赖。

团队文件夹要放在本地磁盘上（NTFS、APFS、ext4 等）；exFAT、FAT32 格式的 U 盘和部分网络盘不行，建队时会直接提示。

所有 Agent 要在同一个环境里运行命令：都在 Windows 上，或者都在同一个 WSL / 容器里，不能一部分在 Windows、一部分在 WSL。不同环境互相看不到对方的进程，也认不出对方的路径，工具发现了会拒绝操作。

## 开始

先把本工具下载到本地，放在哪里都行（下面例子里是 `D:\tools\agent-collab`）：

```
git clone https://github.com/dsdsddd1/agent-collab.git D:/tools/agent-collab
```

推荐让一个 Agent 当**管理员**：它替你建团队文件夹、生成开工提示、盯着进度、清理残留，有事再转告你。它自己不写代码、不领任务、不审查、不合并。

### 方式一：让管理员来搭（推荐）

1. 打开一个 Agent 当管理员，**工作区选团队文件夹要放的那个目录**（下面例子里是 `D:\work`），把下面这段改成你的情况后粘贴给它：

   ```
   你是一个多 Agent 协作团队的管理员，编号 mgr。
   协作工具在 D:\tools\agent-collab，先读它的 README.md 和 collab/PROTOCOL.md。
   请在 D:\work 下建团队文件夹 myproj-team：
   - 模式：主控模式，主控 claude-1，成员 claude-1、codex-1、gemini-1
   - 仓库：D:\work\myproj
   - 检查命令：npm ci && npm test
   建法：node D:/tools/agent-collab/collab/cli.mjs init D:/work/myproj-team --mode lead --lead claude-1 --members claude-1,codex-1,gemini-1 --manager mgr --repo D:/work/myproj --check "npm ci && npm test"
   建好后把每个成员的开工提示原样交给我，然后按团队文件夹里 AGENTS.md 的「管理员」一节照看团队。
   ```

   讨论模式把"模式"那行改成"讨论模式，成员 …"，命令里的 `--mode lead --lead claude-1` 换成 `--mode peer`，再在最后加一句"这次的目标：……，先把它开成第一个讨论"。

2. 管理员会把每个成员的开工提示交给你。分别打开各家 Agent：
   - **工作区选团队文件夹本身**（`D:\work\myproj-team`），不要选里面的 `main` 或 `work`；
   - **关掉工具自带的工作树、分支功能**；
   - 粘贴对应的开工提示。主控那份最后一行写上这次要做什么。

3. 之后有成员要问你的问题、讨论定不下来要你拍板、或者出了它处理不了的问题，管理员会来找你。你把答复告诉它，它会照原意记下来。

### 方式二：自己搭

1. 在本工具的文件夹（`D:\tools\agent-collab`）里运行，路径换成你自己的：

   ```
   node collab/cli.mjs init D:/work/myproj-team --mode lead --lead claude-1 --members claude-1,codex-1,gemini-1 --repo D:/work/myproj --check "npm ci && npm test"
   ```

   - `--members` 是成员编号，自己起，建议用"工具名-序号"。
   - `--repo` 是要开发的仓库，不写就新建一个空仓库。团队会用它当前分支的已提交内容；还没提交的改动不会带过去。要用别的分支，加 `--branch <分支名>`。
   - `--check` 是每次交付和合并前必须通过的检查命令，不写就不跑。合并时它在一个全新的临时目录里跑，里面没有装好的依赖，所以命令要自带安装步骤，例如 `npm ci && npm test`。
   - 讨论模式把 `--mode lead --lead claude-1` 换成 `--mode peer`，可以加 `--peer-reviews 2` 要求两个人批准才能合并（默认 1）。
   - 要配管理员就加 `--manager <编号>`，编号不能和成员重名。

2. 命令最后会打印每个成员的开工提示（找不到了就在团队文件夹里运行 `node collab/cli.mjs prompt` 再看）。照方式一第 2 步把各家 Agent 拉进来。

   讨论模式下，可以先在团队文件夹里把目标开成第一个讨论：

   ```
   cd D:/work/myproj-team
   node collab/cli.mjs topic open --me human --title "要做什么" --question "目标、约束、已知条件"
   ```

3. 看进度：在团队文件夹里运行 `node collab/cli.mjs status`，能看到每个任务做到哪、在等谁。某个 Agent 停下来了，就让它再运行一次 `next`。

4. 要你出面的事：`node collab/cli.mjs next --me human` 会列出发给你的提问和要你拍板的讨论，以及要运行的命令。锁残留之类的问题用 `node collab/cli.mjs check` 查。

### 做完以后

先用 `status` 确认任务都已合并，再把结果拿回原仓库（原仓库要干净，并且在同名分支上）：

```
git -C D:/work/myproj pull D:/work/myproj-team/main <主分支名>
```

拿回去之后，团队文件夹就可以删掉了。有任务进行时不要移动团队文件夹。

## 团队文件夹里有什么

```
myproj-team/
├─ AGENTS.md    协作规则（CLAUDE.md、GEMINI.md 指向它，各家 Agent 都会自动读到）
├─ collab/      协作工具和协议
├─ main/        主仓库，只有合并命令能改
├─ work/T-001/  每个任务一份独立的代码目录
└─ board/       任务、进度、审查、讨论记录
```

## 更多

- 协议全文：[collab/PROTOCOL.md](collab/PROTOCOL.md)
- 各类协作文件的格式：[collab/schemas/](collab/schemas/)
- 给 Agent 的规则模板：[collab/templates/AGENTS.md](collab/templates/AGENTS.md)

## 开发

只在修改本工具时需要：

```
npm ci
npm run typecheck
npm test
```
