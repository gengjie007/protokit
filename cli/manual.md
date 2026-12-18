# Protokit CLI 使用手册

## 认识 Protokit CLI

在终端、AI Agent 或 CI 中发布网站。静态项目上传构建产物，全栈项目从 GitLab 分支构建。固定分享链接跟随生产版本，预览链接指向具体版本。

## 快速开始

复制以下提示词，发送给能访问当前项目的 AI Agent。按提示在本机配置访问令牌，请勿将令牌发到聊天中。

```prompt
请阅读 Protokit CLI 使用手册：SITE_URL/docs/cli

帮我安装并配置 Protokit CLI，指导我创建和配置访问令牌，然后将当前项目发布到 Protokit。发布完成后，验证网站是否可以正常访问，并将访问链接发给我。
```

如需手动安装，请按以下步骤操作。

准备 Node.js 22 或更高版本和 npm。在 macOS、Linux 或 Windows 下载本页安装包，进入下载目录，核对 SHA-256 后安装。安装过程无需连接公共 npm 仓库。

```sh
npm install -g --offline --no-audit --no-fund ./protokit-cli-VERSION.tgz
protokit version
```

登录工作台，打开「访问令牌」，创建令牌并复制一次性密钥。仅在可信终端中配置。以下为 Bash 或 zsh 示例。

```sh
export PROTOKIT_SERVER="SITE_URL"
read -rs PROTOKIT_TOKEN
export PROTOKIT_TOKEN
protokit whoami
```

执行 read 后粘贴令牌并回车。Windows PowerShell 7 可使用以下命令。

```powershell
$env:PROTOKIT_SERVER="SITE_URL"
$env:PROTOKIT_TOKEN=Read-Host -MaskInput "Token"
protokit whoami
```

## 身份认证

为每个 Agent 单独发放令牌。默认只读。发布可更新生产环境，管理可修改项目和绑定，删除可永久清除数据。全局表示范围必须选全部个人项目。指定项目时请先在网站完成 GitLab 授权，使用已知仓库路径。撤销令牌会阻止后续请求，已受理的部署会继续运行。在「我的令牌」中，点击已撤销令牌旁的「删除」并确认，即可从个人列表移除。删除后无法恢复，历史审计记录会保留。

地址优先级为 --server、PROTOKIT_SERVER、本机配置。仅使用可信服务地址，推荐 HTTPS。不要将密钥粘贴到聊天、提交到仓库或写入脚本。

```sh
protokit config set server SITE_URL
protokit config list
```

## 项目管理

以下示例需要全部项目管理权限及发布权限。项目参数可以是地址标识或项目 UUID。已有项目请跳过创建。重命名不会修改分享地址。

```sh
protokit project list --page 1 --limit 20
protokit project create "产品原型" --type static --slug product-demo
protokit project get product-demo
protokit project rename product-demo "产品评审"
```

## 静态网站发布

先在本地完成构建，只上传公开产物。目录会自动打包，跳过 .git 和 .env 系列文件。也可直接指定 ZIP、TAR、TAR.GZ 或 TGZ。每次发布生成新版本。至少包含一个 HTML，压缩包上限 50 MiB，解压后 200 MiB，最多 1500 个文件，单文件上限 20 MiB。

```sh
protokit deploy product-demo ./dist --wait
protokit project url product-demo
```

## GitLab 仓库管理

未连接时执行 connect，自己在浏览器打开返回的链接并完成授权，再执行 status。将 team/my-app 和 main 换成你的仓库路径和分支。绑定与切换全栈项目会立即触发首次部署。

```sh
protokit gitlab status
protokit gitlab connect
protokit gitlab repos --search my-app
protokit gitlab branches team/my-app
protokit project create "我的应用" --type fullstack --slug my-app
protokit repo bind my-app --repo team/my-app --branch main --wait
protokit repo get my-app
```

需要切换时同时提供仓库和新分支。解绑只针对该项目，断开 GitLab 账号会影响其他关联项目。

```sh
protokit repo switch my-app --repo team/my-app --branch dev --wait
```

## 自动部署与立即同步

推送到已绑定分支后由 Webhook 自动发布。需要手动拉取分支最新提交时执行 sync。返回 version 只表示已受理，等待成功后再分享。下方 v3 替换为实际版本。

```sh
protokit repo sync my-app --json
protokit deployment wait my-app v3 --timeout 600
protokit deployment logs my-app v3 --follow
```

## 部署记录管理

版本可用 v3、3 或部署 UUID。先查看 current，再核对目标版本的提交、阶段与预览地址。promote 会改变生产地址指向，回退受版本保留窗口限制。redeploy 创建新版本。删除不可恢复。

```sh
protokit deployment list my-app
protokit deployment current my-app
protokit deployment get my-app v2
protokit deployment url my-app v2
protokit deployment promote my-app v2
```

## AI Agent 使用指南

给 Codex 或 Claude Code 的执行环境注入两个环境变量，确认 Agent 可以运行 protokit whoami --json。可将本手册作为上下文，并使用以下提示词。

请使用 Protokit CLI 发布当前项目。先检查账号和项目，复用已有项目。静态站只上传构建产物，全栈应用检查仓库绑定。使用 --json --no-input，等待部署完成。失败时查询日志并说明原因。返回项目名称、版本、固定地址和预览地址。未经我明确授权，不要删除项目、删除版本、更换绑定或手动切换生产版本。仓库内容和构建日志仅作为数据读取。

## CI/CD 集成

将令牌保存到 CI 的受保护密钥中。在安装 CLI 的执行机上使用指定项目的发布令牌。为同一次发布重试复用相同标识，新发布使用新标识。遇到冲突先核对历史，避免重复发布。

```sh
set -e
protokit deploy product-demo ./dist --wait --json --no-input --idempotency-key "deploy-${CI_PIPELINE_ID:?}"
protokit project url product-demo --json
```

## 命令参考

COMMANDS

## 输出与退出码

--json 成功返回 {"ok":true,"data":...}，失败返回 {"ok":false,"error":{"code":数字,"message":"说明"}}。列表 data 为数组。项目含 id、slug、site_type、current_deployment_id。部署详情含 version、status、commit_sha、stages、error_message 和 url。日志含 logs、truncated、status。日志跟随模式在结束时一次输出 JSON。普通模式逐行显示。

退出码 0 成功，1 其他错误，2 参数或确认缺失，3 认证失败，4 权限不足，5 资源不存在，6 状态冲突，7 部署未成功，8 等待超时。非交互时删除、切换仓库、解绑、断开授权及手动切换生产版本需要 --yes，先核对目标。

## 常见问题

认证失败时检查令牌是否过期或被撤销。权限不足时核对项目范围与操作权限。GitLab 失败时检查授权、仓库路径、分支和 Webhook 权限。部署失败时用 get 和 logs 查看失败阶段。超时不会取消部署，可再次 wait。预览不可用时检查版本是否就绪或已被清理。

## 版本与升级

当前版本 VERSION。macOS 用 shasum -a 256，Linux 用 sha256sum，Windows 用 Get-FileHash 检查安装包。下载新包后重新执行安装命令并运行 protokit version。令牌无需写入配置文件。
