# Protokit 共享 Runner VM

静态项目继续上传 ZIP。全栈项目绑定平台已配置的自建 GitLab 仓库和分支，绑定后发布一次，后续 Push 自动发布。已有静态 GitLab 项目保留原发布链路。

## 1. 准备环境

- 一台独立 Linux VM，初始按 8 vCPU、16 GiB 内存和 150 GiB SSD 申请。一个 Worker 串行构建。构建容器上限 4 vCPU、6 GiB，运行容器上限 1 vCPU、1 GiB。建议为 Docker 数据和下载目录设置容量配额与告警，预留构建、当前版本及上一版并存空间。以真实项目的峰值调整规格。
- 安装 Node.js 22、Git、Docker Engine、Nginx 和提供 `flock` 的 util-linux。VM 同步时钟。只运行一份 Worker。Docker 组成员具有主机管理权限，服务账户仅供 Worker 使用。
- 按受信任团队内测部署。预览网关只对内测用户所在网络开放，使用单独的 DNS 域和通配证书，避免与 Protokit 登录站点共享父域 Cookie。为应用容器限制出网及内网访问，由 VM 网络策略仅放行包管理器和项目需要的测试服务地址。
- Runner 主机需要访问 GitLab HTTPS API 和 Supabase API。GitLab 仓库使用仓库级只读 API 凭据，Runner 通过数字项目 ID 和 SHA 拉取归档。若 GitLab 归档 API 返回 406，则通过 Git HTTPS 浅拉取绑定分支并核对 SHA，凭据也需要能读取该仓库的 Git 内容。使用企业 CA 时为 Node.js 配置受信任 CA。Runner 控制进程使用 Supabase 服务端密钥，将其置于权限受限的系统文件。应用和构建容器均不挂载这些文件或 Docker socket。构建环境需要通过企业代理访问依赖源时，可以在 Worker 环境中设置 `RUNNER_BUILD_HTTPS_PROXY`，只传给构建容器。
- 首版构建契约为仓库根目录的 `package.json` 与锁文件，以及 Node 22。含 `pnpm-lock.yaml` 时由 Corepack 按 `packageManager` 所声明的 pnpm 版本执行冻结锁文件安装和构建。npm 项目执行 `npm ci` 和 `npm run build`。构建完成后由 `npm start` 启动同一个提供 HTML 和 API 的服务。监听 `0.0.0.0:3000`，运行配置通过环境变量注入。归档硬上限为 3 GiB。应用数据需要外部测试存储，实例回收会删除容器文件。需要私有依赖、构建期密钥、多进程或特殊资源拉取的样包，先补齐对应的构建契约。

## 2. 部署

1. **更新 Supabase。** 对当前数据库按迁移顺序应用 `*_fullstack_runner.sql`，再发布 Protokit。现有项目自动归类为静态。全栈队列由服务端访问，客户端只能读取自己的部署结果。
2. **更新 Protokit。** 在现有 Compose 的应用 `.env` 中加入 `RUNNER_PREVIEW_DOMAIN=preview.example.net`，使用当前部署方式重建应用。保留现有 GitLab OAuth 和 Webhook 地址配置。确认 GitLab 能访问 `/api/public/webhooks/gitlab`，且绑定用户有注册项目 Webhook 的权限。
3. **安装 Worker。** 在独立 VM 放置同版代码到 `/opt/protokit`，运行 `npm ci --omit=dev`。创建系统用户和组 `protokit-runner`，让 systemd 创建工作目录。将以下示例保存到 `/etc/protokit-runner/worker.env`。服务密钥用自己的部署工具填入，文件仅允许运维读取。

   ```dotenv
   SUPABASE_URL=https://supabase.example.net
   SUPABASE_SERVICE_ROLE_KEY=<服务端密钥>
   RUNNER_GITLAB_ORIGIN=https://gitlab.example.net
   RUNNER_PREVIEW_DOMAIN=preview.example.net
   RUNNER_PROJECTS_FILE=/etc/protokit-runner/projects.json
   RUNNER_WORK_DIR=/var/lib/protokit-runner
   RUNNER_NODE_IMAGE=node:22-bookworm
   ```

4. **登记内测仓库。** 在 `projects.json` 中按 GitLab 数字项目 ID 配置凭据、无需用户登录的只读 JSON 探测接口以及运行环境变量。文件归服务账户读取，权限设为 `0600`。Worker 每次领取任务时重新读取该文件。允许多个仓库分别配置，生产和测试分支若需不同配置，内测使用分开的仓库。

   ```json
   {
     "123": {
       "token": "<仓库级只读 API 凭据>",
       "apiPath": "/api/health",
       "env": {
         "DATABASE_URL": "<该项目的测试数据库地址>"
       }
     }
   }
   ```

5. **启动 VM 服务。** 在 VM 预拉取所选 Node 镜像，安装 `protokit-runner.service` 到 `/etc/systemd/system/`。如果 Node 或部署路径不同，修改 unit 中的绝对路径。配置 `*.preview.example.net` DNS 到 VM 或企业入口，按 `nginx.conf.example` 安装反向代理并替换域名与证书。网关保留 Host 和请求路径，页面、API 和静态资源都由同一个应用端口处理。

   ```bash
   sudo nginx -t
   sudo systemctl reload nginx
   sudo systemctl daemon-reload
   sudo systemctl enable --now protokit-runner
   sudo journalctl -u protokit-runner -f
   ```

Worker 和应用端口只监听 VM 回环地址。应用由 GitLab 推送触发，队列状态记录在 Supabase。总部署入口仍是 `/p/<slug>/`，跳转到当前部署域名。Worker 会检查 HTML 首页与 JSON API，成功才切换。每个成功版本都有独立入口 `/v/<slug>/<部署 UUID>/`。推送发布后历史版本仍可访问，按原提交重新部署只创建预览。切换生产版本会取消尚未完成的自动发布意图。删除部署或项目后 Worker 回收关联资源。构建输出在 VM 日志中查看，版本页显示简要失败原因。

## 3. 用真实 Coze 项目验收

1. **先验证可从 GitLab 重建。** 检查 Coze 导出 ZIP 的大文件构成及启动脚本。只排除确认可重建的依赖和缓存。将源码、锁文件与必需资源提交到测试仓库，准备独立测试服务和配置。如果 Coze 项目依赖双进程或平台专有服务，先验证能否适配上述单端口契约。
2. **验证首发。** 为测试仓库登记只读凭据与探测路径。创建全栈项目并绑定测试分支。确认无需手动同步就进入排队、构建和就绪状态，页面上的部署 SHA 对应当前分支。通过日常用户浏览器打开稳定入口，刷新一个子页面，运行一个真实后端操作并检查响应和页面显示。
3. **验证两个项目共存。** 用第二个测试仓库创建项目 B，通过两条独立域名访问 A、B。推送一个同时改变 A 可见文案和真实 API 响应的 commit，全程不点手动发布。打开 A 的稳定入口，核对两个变化及部署 SHA，随后确认 B 的页面和 API 仍可用。
4. **验证队列和失败。** 重投同一 Push，确认只有一条有效任务。快速推送两次，确认较早的构建不能覆盖更新版本。推送构建失败或启动后 API 探测失败的提交，确认能看到失败状态，上一版继续提供页面和 API。
5. **验证回退和清理。** 切换生产后确认稳定入口和 API 一起切换，超过 30 分钟仍可唤醒旧版本。删除非生产版本后确认独立入口失效，实例和文件被清理。再删除一个测试项目，确认它的所有实例与预览路由被清理。记录构建时间和 VM 内存、磁盘峰值。
6. **静态回归。** 上传一个既有静态 ZIP，确认版本记录、根页面、资源请求和历史版本切换照常。全栈项目页仅提供 GitLab 发布入口。

首版部署说明及验收步骤基于仓库代码。实际企业 GitLab、VM、网络策略和 Coze 样包需在内测环境验证。

## 沙箱发布后端

Worker 支持 `RUNNER_BACKEND=sandbox`。同一个部署队列只启动一套 Worker。切换新的队列前，备份当前配置并先在测试数据库中试跑。现有 Docker Worker 仍可按本文前面的方式运行。沙箱模式沿用同一个 Nginx 预览入口，使用 [沙箱 Worker unit](protokit-sandbox-runner.service)，无需 Docker socket 或 Docker 组权限。

在 Worker 的受限环境文件中设置以下变量。每套环境使用独立的 `RUNNER_SANDBOX_NAMESPACE`，供实例识别和回收。

```dotenv
RUNNER_BACKEND=sandbox
E2B_DOMAIN=aisandbox.qihoo.net
E2B_VALIDATE_API_KEY=false
E2B_API_KEY=<资源组专用 API 密钥>
RUNNER_SANDBOX_NAMESPACE=protokit-staging-1723
RUNNER_SANDBOX_TEMPLATE=<资源组可用的 Linux 代码沙箱模板 ID>
```

沙箱预览默认凭链接直接访问。网络可达时，打开地址即可访问页面、资源和 API。自建 HTTPS 网关与平台直连地址均沿用同一规则，应用自身的登录和 Authorization 请求头照常工作。Worker 将应用声明的 3001 端口转换为沙箱内 Unix socket，沙箱内代理监听 TCP 3000。Worker 在激活前检查匿名 HTML、JSON API 与内部端口隔离。现有实例若仍使用旧的认证代理，需要重新发布才能使用新的默认规则。自建网关可暂时保留 `RUNNER_SANDBOX_PREVIEW_SECRET` 访问旧版本。

沙箱创建请求默认 365 天，默认开启到期暂停和访问自动唤醒（`lifecycle: { onTimeout: "pause", autoResume: true }`）。Worker 保留暂停实例。分享入口先探测首页，遇到临时错误时可请求 Worker 主动唤醒，失败后间隔至少 2 秒、5 秒重试，最多调用 3 次。每轮等待上限为 30 秒，超时后提示手动重试。同一应用进程内的并发访问共用探测。

主动唤醒需要 Worker 设置 `RUNNER_WAKE_BIND` 为应用可达的私网地址（监听端口 8788），应用设置 `RUNNER_WAKE_ORIGIN=http://<私网地址>:8788`，两端使用相同的 `RUNNER_CONTROL_SECRET`。仅允许应用通过受信任的内部网络访问该接口。未配置时保留网关自动唤醒和首页探测。

Worker 对仍需服务的版本在余量不足 24 小时后续期，不再按版本年龄回收历史沙箱。上线前备份数据库，暂停旧 Worker，执行 `20261216125000_deployment_versions.sql`，再更新 Worker 和应用。静态部署清理由 Worker 通过存储 API 执行，需确保 Worker 持续运行。原仓库解绑后已发布版本仍可通过链接访问，如需撤销请删除对应版本。持久化数据仍由应用的外部数据服务承担。Node 22 基础模板可避免临时下载安装，缺少 Node 22 时，可通过 `RUNNER_SANDBOX_NODE_ARCHIVE` 由 Worker 上传官方 Node.js 22.23.2 Linux x64 归档（`node-v22.23.2-linux-x64.tar.xz`），其 SHA-256 由 Worker 校验。沙箱后端首版源码归档上限为 100 MiB。

正式切换前，在隔离队列配置真实仓库和 API 探测路径，依次验证首次发布、无凭据访问页面和 API、内部端口隔离、Push 更新、失败保留上一版和超过 24 小时后的同实例续期。已有 Docker 版本需要作为独立切换事项处理，避免单个队列中不同 Worker 争抢任务。详见 [智汇云沙箱替代方案](智汇云沙箱替代方案.md)。

### 使用智汇云端口域名进行定向灰度

当站点没有独立通配预览域名时，可在 Protokit 应用和沙箱 Worker 同时设置 `RUNNER_SANDBOX_DIRECT_DOMAIN=aisandbox.qihoo.net`。应用按当前就绪部署查询沙箱 ID，再将预览请求跳转到平台分配的独立 HTTPS 域名。此模式使用平台分配的 HTTPS 域名提供链接直达。数据库需同时应用 `*_fullstack_runner.sql` 与 `*_runner_direct_preview.sql`。

应用和 Worker 可用 `RUNNER_PILOT_BINDING=<Protokit项目UUID>:<GitLab数字仓库ID>:<分支>` 限定同一灰度绑定。灰度应用构建可设置 `VITE_FULLSTACK_PILOT_ONLY=1`，将新建项目限制为静态入口。可为灰度 Webhook 处理配置只读的 `RUNNER_PILOT_GITLAB_READ_TOKEN`，用于验证已限定的仓库分支和提交。


### 开放全栈项目自助发布

移除应用与 Worker 的 `RUNNER_PILOT_BINDING`，并以未设置 `VITE_FULLSTACK_PILOT_ONLY=1` 的方式构建 Protokit。全栈项目仍通过既有 GitLab OAuth 选择平台配置的自建实例、仓库和分支，绑定成功后自动提交首发任务。

应用和沙箱 Worker 配置相同的随机 `RUNNER_CONTROL_SECRET`。Worker 使用 `RUNNER_CONTROL_ORIGIN` 向 Protokit 获取绑定账号的 GitLab 访问令牌。服务仅对有效构建租约、当前绑定和配置的 GitLab 实例返回令牌。Worker 与应用同机时使用 `http://127.0.0.1:3000`，跨机使用 HTTPS。令牌用于 Worker 拉取仓库，不进入项目沙箱。沙箱按仓库根目录识别项目。有 `package.json` 时运行 Node 构建，有 npm 锁文件使用 `npm ci`，缺少锁文件时使用 `npm install`。没有 `package.json` 时可以直接托管静态 HTML，优先以 `index.html` 为首页，否则以根目录唯一的 HTML 为首页。静态仓库不配置 `apiPath`。仓库级 `projects.json` 可为空对象，也可以按需配置 `apiPath` 或环境变量。未指定 `apiPath` 时检查 HTML 首页及内部端口隔离，配置后另检查 JSON API。

沙箱 Worker 启动应用时将 `PORT` 和 `DEPLOY_RUN_PORT` 统一设置为内部端口 `3001`。仓库的启动脚本应采用其中一个变量，例如 `next start --port "${DEPLOY_RUN_PORT:-${PORT:-5000}}"`。沙箱网关仍通过 `3000` 对外提供预览。部署历史会区分应用启动退出、内部端口隔离、首页和 API 探测失败。

若需要保留既有项目的只读 Webhook 凭据，可将 `RUNNER_GITLAB_READ_BINDING` 精确配置为对应项目、仓库和分支，并保留 `RUNNER_PILOT_GITLAB_READ_TOKEN`。该凭据只用于匹配的绑定。
