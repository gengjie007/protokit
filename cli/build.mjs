import { build } from "esbuild";
import { copyFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { commands, options } from "./commands.mjs";
import pkg from "./package.json" with { type: "json" };
await build({
  entryPoints: ["cli/main.mjs"],
  bundle: true,
  platform: "node",
  target: "node22",
  outfile: "cli/dist/protokit.cjs",
});
copyFileSync("node_modules/fflate/LICENSE", "cli/dist/LICENSE.fflate");
mkdirSync("public/cli", { recursive: true });
const filename = execFileSync(
  "npm",
  ["pack", "./cli", "--silent", "--pack-destination", "public/cli"],
  { encoding: "utf8" },
).trim();
const hash = createHash("sha256")
  .update(readFileSync("public/cli/" + filename))
  .digest("hex");
writeFileSync(
  "public/cli/version.json",
  JSON.stringify({ version: pkg.version, filename, hash }),
);
const reference = commands
  .map(
    ([cmd, desc, scope]) =>
      "protokit " + cmd + "    " + desc + " · " + (scope || "读取"),
  )
  .join("\n");
writeFileSync(
  "public/cli/manual.md",
  readFileSync("cli/manual.md", "utf8")
    .replaceAll("VERSION", pkg.version)
    .replace("COMMANDS", "```text\n" + reference + "\n\n" + options + "\n```"),
);
