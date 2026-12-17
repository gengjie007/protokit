// Deployment history is user-visible. Extract diagnostic codes and locations,
// never forward arbitrary output, stack traces, commands or environment values.
const diagnostics = [
  [/next start.*does not work with.*output: export/i, "Next.js 静态导出不能用 next start 启动，请托管 out 目录"],
  [/heap out of memory|allocation failed.*heap limit/i, "Node.js 堆内存不足"],
  [/\bSIGKILL\b/, "进程被强制终止（SIGKILL），请检查内存和资源限制"],
  [/\bENOSPC\b/, "磁盘空间不足（ENOSPC）"],
  [/\bEADDRINUSE\b/, "监听端口已被占用（EADDRINUSE）"],
  [/ERR_PNPM_OUTDATED_LOCKFILE|npm ci.*in sync/i, "依赖清单与锁文件不一致，请更新并提交锁文件"],
  [/\bERESOLVE\b/, "依赖版本冲突（ERESOLVE），请检查依赖版本"],
  [/\b(?:E401|E403|ERR_PNPM_FETCH_40[13])\b/, "依赖源拒绝访问，请检查仓库权限"],
  [/\b(?:ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN)\b/, "网络连接或域名解析失败"],
  [/\bECONNREFUSED\b/, "目标服务拒绝连接（ECONNREFUSED）"],
  [/\b(?:MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND)\b|cannot find module|module not found|can't resolve/i, "找不到模块，请检查依赖声明和导入路径"],
  [/not assignable to type/i, "TypeScript 类型不匹配"],
  [/type error:|error TS\d+:/i, "TypeScript 类型检查失败"],
  [/syntaxerror:|syntax error|parsing error:/i, "代码语法错误"],
  [/\b(?:E404|ETARGET)\b/, "依赖包或指定版本不存在，请检查包名和版本"],
  [/\bEINTEGRITY\b/, "依赖包完整性校验失败"],
  [/\bReferenceError:/, "引用了未定义的变量"],
  [/\bTypeError:/, "运行时类型错误"],
  [/\bENOENT\b/, "找不到文件或目录（ENOENT）"],
  [/\bEACCES\b/, "没有访问权限（EACCES）"],
  [/failed to compile/i, "编译失败，请检查项目构建输出"],
];

export function failureSummary(stage, output) {
  const log = [output.stderr, output.stdout].map((s) => s?.slice(-16384) ?? "")
    .join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  const location = log.match(/^(?:\.\/|\/var\/tmp\/protokit-source\/)?([\w./-]{1,64}\.(?:[cm]?[jt]sx?|vue|sh|css))(?::(?: line )?|\()(\d{1,6})(?:[:,](\d{1,5}))?/m);
  const at = location ? location.slice(1).filter(Boolean).join(":") + " " : "";
  const script = log.match(/missing script: ["'](build|start)["']/i);
  const tool = log.match(/\b(pnpm|npm|yarn|next|vite|tsc|node|corepack): (?:command )?not found/);
  const code = log.match(/\b(?:TS\d{4,5}|ERR_PNPM_[A-Z_0-9]{2,45}|SyntaxError|TypeError|ReferenceError|RangeError|E404|EUSAGE|ETARGET|EINTEGRITY)\b/);
  let reason = diagnostics.find(([pattern]) => pattern.test(log))?.[1];
  if (script) reason = `package.json 缺少 ${script[1]} 脚本`;
  else if (tool) reason = `找不到 ${tool[1]} 命令，请检查工具依赖`;
  else if (output.name === "TimeoutError") reason = "命令执行超时";
  // SDK transport failures may only provide a message. Never expose its raw contents.
  if (!reason && !Number.isInteger(output.exitCode) && output.message) {
    const message = String(output.message);
    if (/deadline exceeded|timed? ?out/i.test(message))
      reason = "沙箱命令或通信超时，未收到退出码";
    else if (/ECONNRESET|socket hang up|connection (?:closed|reset)|stream (?:closed|terminated)|fetch failed|\[unavailable\]/i.test(message))
      reason = "沙箱通信中断，未收到退出码，请重新部署";
    else if (output.name === "NotFoundError")
      reason = "未找到沙箱或执行进程，请重新部署";
    else if (output.name === "AuthenticationError")
      reason = "沙箱服务认证失败，请联系管理员";
    else reason = "未收到沙箱命令退出码，请重试并检查沙箱连接和资源状态";
  }
  const detail = [code?.[0], reason].filter(Boolean).join(" ");
  return `${stage} · ${at}${detail || "未识别到具体原因，请联系管理员核对该版本日志"}`;
}
