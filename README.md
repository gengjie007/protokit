# Protokit

**用 AI 做的网站，一键发布。**

Protokit 是面向团队的网站发布与预览平台。将 AI 开发的展示页面、交互原型或带后端功能的应用发布为可访问的网站，通过固定链接分享给团队体验。

## 当前功能

| 功能         | 说明                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------ |
| 静态网站发布 | 上传 ZIP、TAR、TAR.GZ 或 TGZ 格式的网站文件包，发布 HTML、CSS、JavaScript 和其他静态资源   |
| 全栈应用发布 | 绑定平台配置的 GitLab 仓库与分支，自动发起首次发布；后续 Push 自动触发构建、启动与就绪检查 |
| 固定分享入口 | 每个项目使用 `/p/<项目标识>/` 作为稳定入口，更新版本后仍可使用原链接                       |
| 沙箱自动唤醒 | 默认超时暂停、访问唤醒；原分享入口等待就绪并自动重试，减少冷启动期间的访问错误             |
| 版本管理     | 查看部署状态和历史版本；静态项目可切换历史版本，全栈项目可在保留窗口内回退                 |
| 项目管理     | 创建、查看和删除项目，不同账号独立管理自己的项目与发布记录                                 |
| 管理配置     | 管理员配置 GitLab 实例、应用参数与回调地址                                                 |
| 外观主题     | 顶部导航切换浅色、深色或跟随系统，自动记住偏好，覆盖工作台、表单、弹窗和通知               |

静态上传包应包含可直接访问的网页或已构建的前端产物。上传上限为 50 MiB，解压后总量不超过 200 MiB、文件数不超过 1,500、单文件不超过 20 MiB；还需满足实际对象存储的限制。

全栈发布需要单独部署 Worker，并配置可用的运行后端。Worker 支持 Docker 和代码沙箱两种方式；发布就绪后切换当前版本，失败时保留上一成功版本。应用的数据持久化由外部数据库或存储承担。

## 技术组成

- 页面与服务端：React、TypeScript、TanStack Start、Vite、Nitro。
- 样式与组件：Tailwind CSS、Radix UI。
- 数据与文件：Supabase PostgreSQL、Auth、Storage。
- 全栈执行：独立 Worker，使用 Docker 或代码沙箱进行构建和运行。

Protokit 本身需要 Node 服务，不能仅将前端文件放入静态服务器运行。

## 本地开发

### 1. 准备环境

- Node.js 22，建议使用 22.18 或更新的 22.x 版本；npm。
- 可用的 Supabase 实例，已完成下文的数据初始化。
- 可访问开发环境的账号；账号与权限由部署管理员配置。
- 验证 GitLab 自动发布时，还需可用的 GitLab 实例和 Worker。

```bash
git clone https://github.com/gengjie007/protokit.git
cd protokit
npm ci
```

### 2. 配置环境变量

在项目根目录创建 `.env`，按实际部署填写。以下均为占位值：

```dotenv
VITE_SUPABASE_URL=https://supabase.example.com
VITE_SUPABASE_PUBLISHABLE_KEY=replace-with-public-key
VITE_SUPABASE_PROJECT_ID=replace-with-project-reference

SUPABASE_URL=https://supabase.example.com
SUPABASE_PUBLISHABLE_KEY=replace-with-public-key
SUPABASE_SERVICE_ROLE_KEY=replace-with-server-key

PUBLIC_SITE_URL=http://127.0.0.1:8080
PUBLIC_WEBHOOK_ORIGIN=https://protokit.example.com
```

| 配置                                                 | 用途                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------- |
| `VITE_SUPABASE_URL`、`VITE_SUPABASE_PUBLISHABLE_KEY` | 构建期的浏览器端配置，与服务端指向同一 Supabase 实例                      |
| `VITE_SUPABASE_PROJECT_ID`                           | Supabase 项目标识，按实际实例填写                                         |
| `SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`           | 服务端访问 Supabase 的基础配置                                            |
| `SUPABASE_SERVICE_ROLE_KEY`                          | 仅供服务端使用的管理密钥                                                  |
| `PUBLIC_SITE_URL`                                    | 当前环境的平台访问地址；本地开发时与实际使用的端口一致                    |
| `PUBLIC_WEBHOOK_ORIGIN`                              | GitLab 可访问的平台地址；本地地址不可达时，自动发布应在可达的测试环境验证 |

启用 GitLab 集成还需配置 `GITLAB_TOKEN_ENC_KEY` 与 `GITLAB_OAUTH_STATE_KEY`，两者分别使用独立的随机值，可通过 `openssl rand -base64 32` 生成。已有环境应保留原值。实例与应用信息可由管理员在工作台设置页配置。

`.env` 已加入 Git 忽略规则。服务端密钥不要放入 `VITE_*` 变量，也不要提交到仓库。

### 3. 初始化数据服务

首次使用全新数据库时，按以下顺序准备：

1. 按文件名升序执行 `supabase/migrations/` 中的 SQL 迁移。
2. 依次执行 `drizzle/migrations/0000_admin_roles_and_gitlab_settings.sql` 和 `drizzle/migrations/0001_gitlab_settings_app_credentials.sql`。
3. 在 Supabase Storage 创建名为 `prototypes` 的私有桶，单对象上限至少为 20 MiB，并允许网站需要的文件类型。
4. 配置应用访问权限，并确认管理账号具有 `admin` 角色。

现有数据库先核对迁移记录，只执行尚未应用的迁移；部分 SQL 不支持重复执行。仓库中的 Docker Compose 仅启动 Protokit 应用，不会安装 Supabase 或创建存储桶。

### 4. 启动开发服务

```bash
npm run dev -- --host 127.0.0.1 --port 8080
```

打开 `http://127.0.0.1:8080`。需要切换端口时，同时调整本地环境中的平台访问地址。

### 5. 常用检查

```bash
# TypeScript 类型检查
npx tsc --noEmit

# 代码检查
npm run lint

# 静态文件解析、沙箱生命周期与分享入口等待重试测试
node --experimental-strip-types --test tests/archive.test.ts tests/sandbox-preview.test.mjs tests/sandbox-wakeup.test.ts
```

`npm run build` 使用构建配置的默认目标。部署到自有 Node 服务器时，应按下文设置 `DEPLOY_TARGET=node`。

## 线上部署

### 方式一：Docker Compose

服务器需要 Docker Engine 与 Docker Compose v2，并能访问依赖源、Supabase 及使用中的 GitLab 实例。

1. 获取代码，按前文完成数据库和存储初始化。
2. 在项目根目录配置生产 `.env`，将平台访问地址、Webhook 地址和 Supabase 配置替换为实际值。
3. 执行构建与启动：

```bash
chmod 600 .env
docker compose build app
docker compose up -d app
docker compose ps
docker compose logs --tail=100 app
curl -I http://127.0.0.1:3000/
```

仓库的 `Dockerfile` 已设置 `DEPLOY_TARGET=node`，使用 Node 22 构建并运行 `.output/server/index.mjs`。默认将宿主机 3000 端口映射到容器 3000 端口。

通过反向代理对外提供服务时，将端口映射改为 `127.0.0.1:3001:3000`，由代理转发至 `127.0.0.1:3001`，并自行配置域名与证书。`deploy/nginx.conf` 和 `deploy/nginx-ip.conf` 可作为配置参考，使用前替换示例中的站点和上游地址。

`VITE_*` 变量会写入浏览器构建产物，修改后必须重新构建镜像。仅重启容器不会更新这些值。

### 方式二：直接运行 Node 产物

在配置好 `.env` 的项目目录执行：

```bash
npm ci
DEPLOY_TARGET=node npm run build
NODE_ENV=production PORT=3000 node --env-file=.env .output/server/index.mjs
```

生产环境应使用进程管理工具保持服务运行，并按需配置反向代理。项目未定义 `npm start`，请使用上述服务端入口启动 Protokit。

### 启用全栈发布

仅启动 Protokit 应用容器，不会自动获得全栈构建能力。还需：

1. 部署独立 Worker，同一发布队列只运行一套 Worker。
2. 选择 Docker 或沙箱后端，并配置构建资源、工作目录与项目运行环境。
3. 配置 `RUNNER_PREVIEW_DOMAIN`；使用沙箱直连域名时，配置 `RUNNER_SANDBOX_DIRECT_DOMAIN`。
4. 通过私有环境文件配置 Worker 的服务端凭据；使用动态仓库凭据时，应用与 Worker 配置相同的 `RUNNER_CONTROL_SECRET`，并设置 Worker 的 `RUNNER_CONTROL_ORIGIN`。
5. 在平台设置中配置 GitLab，确认 Push Webhook 能访问平台，然后创建全栈项目并绑定仓库与分支。

Worker 的服务配置与启动示例见 [Runner 部署说明](deploy/runner/README.md)。全栈应用应遵守所选后端的构建与端口约定；沙箱后端为应用设置 `PORT=3001` 和 `DEPLOY_RUN_PORT=3001`。

### 沙箱自动暂停、自动唤醒与分享链接

以下策略适用于沙箱后端，不改变静态文件托管或 Docker 后端的运行方式。新建沙箱默认启用 `AutoPause=true` 和 `AutoResume=true`，SDK 配置为：

```js
const sandboxOptions = {
  lifecycle: { onTimeout: "pause", autoResume: true },
};
```

- **自动暂停**：达到配置的运行超时时间后暂停，不因该次超时直接销毁实例。这里的超时指运行时间，不是无人访问时长。
- **自动唤醒**：访问暂停实例时触发恢复。Worker 不会定时主动拉起暂停实例，也不会为暂停实例续期，以便实例保持暂停直至收到访问。
- **等待就绪后打开**：建议始终分享 `/p/<项目标识>/` 入口。平台先检查网站是否可访问，重试唤醒期间的临时连接错误与状态码，再跳转到请求的页面，保留路径和查询参数。
- **较慢的冷启动**：入口默认等待最多约 25 秒；尚未就绪时显示“网站正在唤醒”页面，每 2 秒自动重试，也可点击“立即重试”。正常唤醒无需用户反复手动刷新，耗时取决于实例恢复与应用就绪速度。

新默认策略只在创建沙箱时应用。升级已有部署时，应同时核对存量实例的策略；必要时按原代码提交重建，验证新实例就绪后再切换分享入口。仅更新应用或 Worker 镜像不会修改已有实例的创建配置。

验收时先暂停一个已发布实例，确认它保持暂停，再直接访问原分享链接，检查实例恢复、页面及样式和脚本加载情况。若持续无法打开，应检查网关与应用状态，不能将所有访问失败都视为正常唤醒等待。

### 更新与回退

使用仓库默认 Compose 配置时，更新前保留当前镜像：

```bash
docker tag prototype-host:latest prototype-host:before-update
git pull --ff-only
docker compose build app
docker compose up -d app
```

每次更新应使用不同的备份标签。检查首页、工作台、已有项目入口和容器日志，确认正常后完成发布。构建期间原容器继续运行，替换容器时会有短暂中断。

仅回退应用镜像：

```bash
docker tag prototype-host:before-update prototype-host:latest
docker compose up -d --no-build --force-recreate app
```

如果实际部署使用额外的 Compose 配置文件或独立镜像标签，更新与回退都应沿用原有 `-f` 参数和镜像约定。发布前备份运行配置；涉及数据库变更时，另行备份数据，并核对迁移与旧版本的兼容性。镜像回退不会撤销数据库变更。

## 发布验收

- 首页和工作台正常加载，已有项目与分享入口可访问。
- 静态项目上传网站文件后能访问页面与资源，历史版本可切换。
- 全栈项目首次发布成功；Push 自动生成新版本，构建失败时原成功版本仍可访问。
- 沙箱暂停后仍可通过原分享链接触发唤醒；等待期间自动重试，最终页面与资源正常加载，无需手动刷新。
- 浅色、深色与跟随系统切换正常，刷新后保留偏好；表单、下拉菜单、弹窗和通知显示一致。

## 目录结构

```text
src/                  页面、公共组件与服务端逻辑
public/               平台公共资源
supabase/migrations/  业务数据库迁移
drizzle/migrations/   角色与平台配置迁移
deploy/               容器、反向代理与 Worker 部署文件
tests/                自动化测试
```

## CLI 与个人访问令牌

先按迁移顺序应用 `supabase/migrations/20261217180000_cli.sql` 和 `supabase/migrations/20261218120000_cli_token_delete.sql`，再更新 Node 应用。服务端需要现有 Supabase 服务角色配置，建议为站点配置 HTTPS 和固定的 `PUBLIC_SITE_URL`。反向代理须向应用透传 `/api/v1/*` 的 Authorization 请求头，保留上传大小和超时配置。

`npm run dev` 与 `npm run build` 会先执行 `npm run build:cli`，在 `public/cli/` 生成自包含 npm 包、校验值和 Markdown 手册。手动调用 Vite 前请先生成这些文件。升级时调整 `cli/package.json` 的版本号。访问 `/docs/cli` 下载安装包，在工作台 `/tokens` 创建令牌。仅在受信任的客户端设置 PROTOKIT_TOKEN。

### API v1

以下路径均相对 `/api/v1`，请求使用 `Authorization: Bearer <token>`。成功返回 `{ok:true,data}`，失败返回 `{ok:false,error:{code,message}}`。列表参数为 page 和 limit。项目支持 UUID 或 slug，版本支持 UUID、vN 或数字。

| 路径 | 方法和输入 |
| --- | --- |
| /me | GET 身份与权限 |
| /projects | GET 列表，POST JSON 提交 name、type 和可选 slug |
| /projects/:id | GET 详情，PATCH 修改 name，DELETE 删除 |
| /gitlab/status、/gitlab/repos、/gitlab/branches | GET，仓库支持 search，分支需要 repo |
| /gitlab/connect、/gitlab/disconnect | POST 获取授权链接或断开连接 |
| /projects/:id/repository | GET 绑定，POST 子路径 /bind、/switch（repo 和 branch）、/sync、/unbind |
| /projects/:id/deployments | GET 历史，POST 压缩包原始字节，X-Archive-Name 为 URL 编码文件名 |
| /projects/:id/deployments/:version | GET 详情，current 查询生产版本，/logs?after=0 读取后续最多 500 行 |
| /projects/:id/deployments/:version/{promote,redeploy,delete} | POST，expected 必须是查询项目时的 current_deployment_id，可为 null |

绑定、切换、同步、静态发布、重新部署及切换生产版本可带 Idempotency-Key。相同令牌和标识只执行一次，成功后原样重试返回已保存结果，内容变化或首次请求尚未成功时返回 409。遇到冲突先查询实际状态。

执行 `DEPLOY_TARGET=node npm run build && node --test tests/cli.test.mjs` 测试离线安装、API 与模拟后端。数据库测试在有测试用户的迁移后环境执行 `tests/cli.sql`，结尾回滚。
