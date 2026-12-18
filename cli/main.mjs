#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  readFileSync,
  writeFileSync,
  lstatSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { join, basename } from "node:path";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { setTimeout as pause } from "node:timers/promises";
import { zipSync } from "fflate";
import { commands, options } from "./commands.mjs";
import pkg from "./package.json" with { type: "json" };
const json = process.argv.includes("--json");
function fail(message, code = 2) {
  throw Object.assign(new Error(message), { exit: code });
}
function archive(path) {
  const stat = lstatSync(path);
  if (stat.isFile() && stat.size <= 50 * 1024 ** 2)
    return [basename(path), readFileSync(path)];
  if (!stat.isDirectory()) fail("请选择目录或不超过 50 MiB 的压缩包");
  const entries = Object.create(null);
  let total = 0,
    count = 0;
  function walk(dir, prefix) {
    for (const f of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = join(dir, f.name),
        key = prefix + f.name;
      if (f.name === ".git" || /^\.env($|\.)/.test(f.name)) continue;
      if (f.isDirectory()) walk(full, key + "/");
      else if (f.isFile()) {
        const size = lstatSync(full).size;
        if (
          ++count > 1500 ||
          size > 20 * 1024 ** 2 ||
          (total += size) > 200 * 1024 ** 2
        )
          fail("目录超过上传限制");
        entries[key] = [readFileSync(full), { mtime: new Date(2000, 0, 1) }];
      } else fail("不支持特殊文件或符号链接");
    }
  }
  walk(path, "");
  return ["site.zip", zipSync(entries)];
}
function server(value) {
  const u = new URL(value);
  if (
    !["https:", "http:"].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.pathname !== "/" ||
    u.search ||
    u.hash
  )
    fail("请填写站点根地址");
  return u.origin;
}
async function main() {
  const flags = {};
  for (const k of ["json", "help", "no-input", "yes", "follow", "wait"])
    flags[k] = { type: "boolean" };
  for (const k of [
    "type",
    "slug",
    "page",
    "limit",
    "repo",
    "branch",
    "search",
    "server",
    "timeout",
    "idempotency-key",
  ])
    flags[k] = { type: "string" };
  const { positionals: a, values: o } = parseArgs({
    options: flags,
    allowPositionals: true,
  });
  const [group, verb] = a;
  const cmd = ["project", "repo", "deployment", "gitlab", "config"].includes(
    group,
  )
    ? group + " " + verb
    : group;
  const spec = commands.find(
    ([s]) =>
      s.split(" <")[0].split(" [")[0] ===
      (cmd === "config set" ? "config set server" : cmd),
  );
  if (o.help || !a.length) {
    const lines = (
      spec ? [spec] : commands.filter(([s]) => !group || s.startsWith(group))
    ).map(([s, d, r]) => "protokit " + s + "   " + d + " · " + (r || "读取"));
    return [...lines, options, "示例：protokit project list --json"].join("\n");
  }
  if (!spec || a.length !== spec[0].split(/ --| \[/)[0].split(" ").length)
    fail("命令或参数错误，请使用 --help");
  if (cmd === "project create" && !["static", "fullstack"].includes(o.type))
    fail("请指定 --type static 或 fullstack");
  if (["repo switch", "repo bind"].includes(cmd) && (!o.branch || !o.repo))
    fail("请指定 --repo 和 --branch");
  if (cmd === "version") return pkg.version;
  const config = join(homedir(), ".protokit.json");
  if (cmd === "config set") {
    if (a[2] !== "server") fail("仅支持设置 server");
    const value = { server: server(a[3]) };
    writeFileSync(config, JSON.stringify(value), { mode: 0o600 });
    return value;
  }
  const base =
    o.server ||
    process.env.PROTOKIT_SERVER ||
    (existsSync(config) && JSON.parse(readFileSync(config)).server);
  const token = process.env.PROTOKIT_TOKEN;
  if (cmd === "config list")
    return { server: base || null, tokenConfigured: !!token };
  if (!base || !token) fail("请配置 PROTOKIT_SERVER 和 PROTOKIT_TOKEN", 3);
  const root = server(base) + "/api/v1/";
  const seconds = Number(o.timeout ?? 600);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400)
    fail("超时范围 1–86400 秒");
  const deadline = Date.now() + seconds * 1000;
  const project = group === "deploy" ? verb : a[2],
    v = a[3];
  if (
    ["project", "repo", "deployment", "deploy"].includes(group) &&
    project &&
    cmd !== "project create" &&
    !/^[\w-]+$/.test(project)
  )
    fail("项目请使用 slug 或 UUID");
  if (group === "deployment" && v && !/^(v?\d+|[a-f0-9-]{36})$/i.test(v))
    fail("版本格式错误");
  const p = "projects/" + project,
    d = p + "/deployments",
    detail = d + "/" + v;
  async function call(path, method = "GET", data, file) {
    if (Date.now() >= deadline) fail("等待超时，请查询部署记录", 8);
    const headers = { Authorization: "Bearer " + token };
    if (file) headers["x-archive-name"] = encodeURIComponent(file[0]);
    else if (data) headers["content-type"] = "application/json";
    if (o["idempotency-key"]) headers["idempotency-key"] = o["idempotency-key"];
    const res = await fetch(root + path, {
      method,
      headers,
      body: file ? file[1] : JSON.stringify(data),
      redirect: "error",
      signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    });
    const out = await res.json();
    if (!res.ok || !out.ok)
      fail(
        out.error?.message || "请求失败",
        { 400: 2, 413: 2, 401: 3, 403: 4, 404: 5, 409: 6, 422: 7 }[
          res.status
        ] || 1,
      );
    return out.data;
  }
  const query = new URLSearchParams({
    page: o.page || "1",
    limit: o.limit || "50",
  });
  if (o.search) query.set("search", o.search);
  if (cmd === "gitlab branches") query.set("repo", project);
  const change = [
    "deployment promote",
    "deployment redeploy",
    "deployment delete",
  ].includes(cmd);
  const current = change ? await call(p) : null;
  if (
    [
      "project delete",
      "gitlab disconnect",
      "repo switch",
      "repo unbind",
      "deployment delete",
      "deployment promote",
    ].includes(cmd) &&
    !o.yes
  ) {
    if (!process.stdin.isTTY || o["no-input"] || json)
      fail("该操作需要显式 --yes 确认");
    const rl = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    try {
      if ((await rl.question("确认 " + a.join(" ") + "？输入 yes：")) !== "yes")
        fail("已取消");
    } finally {
      rl.close();
    }
  }
  async function wait(path, logs = false) {
    let after = 0,
      items = [];
    for (;;) {
      const state = await call(path + (logs ? "/logs?after=" + after : ""));
      if (logs) {
        items.push(...state.logs);
        if (!json)
          for (const row of state.logs) console.log(row.at, row.message);
        if (state.logs.length) {
          after = state.logs.at(-1).seq;
          if (state.logs.length === 500) continue;
        }
        if (
          !o.follow ||
          !["queued", "building", "uploading"].includes(state.status)
        )
          return json ? { ...state, logs: items } : state.status;
      } else if (state.status === "ready") return state;
      else if (!["queued", "building", "uploading"].includes(state.status))
        fail(state.error_message || state.status, 7);
      await pause(Math.min(2000, Math.max(0, deadline - Date.now())));
    }
  }
  let out;
  switch (cmd) {
    case "whoami":
      return call("me");
    case "project list":
      return call("projects?" + query);
    case "project get":
      return call(p);
    case "project url":
      return (await call(p)).url;
    case "project create":
      return call("projects", "POST", {
        name: project,
        type: o.type,
        slug: o.slug,
      });
    case "project rename":
      return call(p, "PATCH", { name: v });
    case "project delete":
      return call(p, "DELETE");
    case "repo get":
      return call(p + "/repository");
    case "deploy":
      out = await call(d, "POST", null, archive(a[2]));
      break;
    case "deployment list":
      return call(d + "?" + query);
    case "deployment current":
      return call(d + "/current");
    case "deployment get":
      return call(detail);
    case "deployment url":
      return (await call(detail)).url || fail("版本不可访问", 6);
    case "deployment logs":
      return wait(detail, true);
    case "deployment wait":
      return wait(detail);
    default:
      if (group === "gitlab")
        return call(
          "gitlab/" + verb + "?" + query,
          ["connect", "disconnect"].includes(verb) ? "POST" : "GET",
        );
      if (group === "repo")
        out = await call(p + "/repository/" + verb, "POST", {
          repo: o.repo,
          branch: o.branch,
        });
      else if (change)
        out = await call(detail + "/" + verb, "POST", {
          expected: current.current_deployment_id,
        });
      else fail("未知命令");
  }
  return o.wait && out.version ? wait(d + "/" + out.version) : out;
}
main()
  .then((data) =>
    console.log(
      json
        ? JSON.stringify({ ok: true, data })
        : typeof data === "string"
          ? data
          : JSON.stringify(data, null, 2),
    ),
  )
  .catch((e) => {
    const code =
      e.exit ||
      (e.name === "TimeoutError"
        ? 8
        : e.code?.startsWith("ERR_PARSE_ARGS")
          ? 2
          : 1);
    if (json)
      console.log(
        JSON.stringify({ ok: false, error: { code, message: e.message } }),
      );
    else console.error(e.message);
    process.exitCode = code;
  });
