# Prototype Cloud

我想做一个网站，用户可以上传自己的代码包文件，能自动部署快速生成可预览前端原型的域名地址。支持多租户，支持身份验证登录。

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/b00536b3-e6fe-438a-9991-4472517f01ae).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

## 公司 SSO 本地验证

运行 `npm run dev -- --host 127.0.0.1 --port 3000`，打开 `http://localhost:3000`，点击首页「登录」。在公司统一登录页保留默认的「奇虎用户」，输入域账号密码，成功后回到 `/dashboard`。

- 开发模式回调使用当前访问的本地站点，不使用生产 `PUBLIC_SITE_URL`。浏览器与本地服务都需要能访问公司 SSO。
- 服务端需要已有的 `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`，前端需要已有的 Supabase 配置。
- 可设置 `SSO_COOKIE_SECRET` 作为独立随机密钥；未设置时，使用服务端 Supabase 密钥派生加密密钥。
- Docker 生产环境未设置 `SSO_SITE_URL` 时使用 `PUBLIC_SITE_URL`；当前域名入口为 `http://protokit.qihoo.net`。该地址用于生成回调以及同源校验。
- 回调携带随机 `state`，服务端用原始 `ref` 和一次性 `sid` 获取身份；登录中间凭证通过短期加密 HttpOnly Cookie 传递，不写入跳转 URL。
- 仅依据 SSO 返回的邮箱匹配账号；同邮箱复用原用户 ID 和项目，不同邮箱由 Supabase 创建账号，不合并数据。SSO 不返回域密码，所以不修改原账号密码。
- 旧 SSO 响应没有独立域字段，目前保守要求邮箱为 `@360.cn` 且 `memberOf` 包含奇虎目录后缀 `DC=corp,DC=qihoo,DC=net`。这不是协议保证的域标识，生产启用前需由 SSO 维护方确认适用性。
- `/auth` 保留原邮箱/Google 登录及 SSO 重试入口；退出只清理本站 Supabase 会话，不执行公司 SSO 全局退出。

认证流程测试：`node --experimental-strip-types --test tests/sso.test.ts`。测试使用模拟 SSO 响应，不创建真实用户。
