import { test } from "node:test";
import assert from "node:assert/strict";
import { File } from "node:buffer";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, zipSync } from "fflate";
import { packTar } from "modern-tar";
import {
  extractArchive,
  MAX_ARCHIVE_BYTES,
  MAX_FILE_BYTES,
} from "../src/lib/archive.ts";

const html = new TextEncoder().encode("<h1>ready</h1>");
const file = (name: string, bytes: Uint8Array) => new File([bytes], name);

test("ZIP, tar, tar.gz and tgz deploy the same files from one root directory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "protokit-archive-"));
  try {
    mkdirSync(join(dir, "site", "assets"), { recursive: true });
    writeFileSync(join(dir, "site", "index.html"), html);
    writeFileSync(join(dir, "site", "assets", "app.js"), "console.log(1)");
    execFileSync("tar", ["-cf", join(dir, "site.tar"), "-C", dir, "site"], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    execFileSync("zip", ["-q", "-r", join(dir, "site.zip"), "site"], {
      cwd: dir,
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    const tar = readFileSync(join(dir, "site.tar"));
    for (const [name, bytes] of [
      ["site.zip", readFileSync(join(dir, "site.zip"))],
      ["site.tar", tar],
      ["site.tar.gz", gzipSync(tar)],
      ["site.tgz", gzipSync(tar)],
    ] as const) {
      const extracted = await extractArchive(file(name, bytes));
      assert.deepEqual(extracted.map((item) => item.path).sort(), [
        "assets/app.js",
        "index.html",
      ]);
      assert.deepEqual(
        extracted.find((item) => item.path === "index.html")?.data,
        html,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reads tar files with long PAX names", async () => {
  const dir = mkdtempSync(join(tmpdir(), "protokit-archive-"));
  try {
    mkdirSync(join(dir, "site"));
    const longName = `${"a".repeat(110)}.js`;
    writeFileSync(join(dir, "site", "index.html"), html);
    writeFileSync(join(dir, "site", longName), "console.log(1)");
    execFileSync("tar", ["-cf", join(dir, "long.tar"), "-C", dir, "site"], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    const extracted = await extractArchive(
      file("long.tar", readFileSync(join(dir, "long.tar"))),
    );
    assert.ok(extracted.some((item) => item.path === longName));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("accepts named HTML pages without index.html", async () => {
  const extracted = await extractArchive(
    file(
      "pages.zip",
      zipSync({
        "site/alpha.html": html,
        "site/beta.html": html,
        "site/assets/app.js": new TextEncoder().encode("console.log(1)"),
      }),
    ),
  );
  assert.deepEqual(extracted.map((item) => item.path).sort(), [
    "alpha.html",
    "assets/app.js",
    "beta.html",
  ]);
});

test("rejects unsupported, broken, unsafe and missing-entry archives", async () => {
  await assert.rejects(extractArchive(file("site.rar", html)), /请上传/);
  await assert.rejects(extractArchive(file("bad.zip", html)), /ZIP 压缩包损坏/);
  await assert.rejects(extractArchive(file("bad.tgz", html)));
  await assert.rejects(
    extractArchive(file("missing.zip", zipSync({ "site/readme.txt": html }))),
    /缺少 HTML 页面/,
  );
  await assert.rejects(
    extractArchive(file("unsafe.zip", zipSync({ "../index.html": html }))),
    /非法路径/,
  );
  await assert.rejects(
    extractArchive({ name: "huge.tar", size: MAX_ARCHIVE_BYTES + 1 } as File),
    /50 MiB/,
  );
});

test("rejects tar symbolic links and oversized files", async () => {
  const linkTar = await packTar([
    { header: { name: "site/index.html", size: html.length }, body: html },
    {
      header: {
        name: "site/link",
        type: "symlink",
        linkname: "index.html",
        size: 0,
      },
    },
  ]);
  await assert.rejects(
    extractArchive(file("links.tar", linkTar)),
    /不支持的文件类型/,
  );

  const dir = mkdtempSync(join(tmpdir(), "protokit-archive-"));
  try {
    const large = join(dir, "index.html");
    writeFileSync(large, Buffer.alloc(MAX_FILE_BYTES + 1));
    execFileSync(
      "tar",
      ["-cf", join(dir, "large.tar"), "-C", dir, "index.html"],
      { env: { ...process.env, COPYFILE_DISABLE: "1" } },
    );
    await assert.rejects(
      extractArchive(file("large.tar", readFileSync(join(dir, "large.tar")))),
      /文件过大/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects archives with too many files", async () => {
  const entries: Record<string, Uint8Array> = { "index.html": html };
  for (let i = 0; i < 1500; i++) entries[`file-${i}.txt`] = new Uint8Array();
  await assert.rejects(
    extractArchive(file("many.zip", zipSync(entries))),
    /文件数量超出上限/,
  );
});

test("rejects encrypted ZIP entries and ZIP symbolic links", async () => {
  const encrypted = zipSync({ "index.html": html });
  const encryptedView = new DataView(encrypted.buffer);
  const central = encrypted.findIndex(
    (_, i) => encryptedView.getUint32(i, true) === 0x02014b50,
  );
  encryptedView.setUint16(central + 8, 1, true);
  await assert.rejects(
    extractArchive(file("encrypted.zip", encrypted)),
    /不支持加密/,
  );

  const linked = zipSync({ "index.html": html });
  const linkedView = new DataView(linked.buffer);
  const linkCentral = linked.findIndex(
    (_, i) => linkedView.getUint32(i, true) === 0x02014b50,
  );
  linked[linkCentral + 5] = 3;
  linkedView.setUint32(linkCentral + 38, 0xa0000000, true);
  await assert.rejects(
    extractArchive(file("link.zip", linked)),
    /链接或特殊文件/,
  );
});

test("rejects ZIP files whose contents fail the checksum", async () => {
  const bytes = zipSync({ "index.html": html }, { level: 0 });
  bytes[40] ^= 1;
  await assert.rejects(
    extractArchive(file("damaged.zip", bytes)),
    /ZIP 文件损坏/,
  );
});

test("rejects a compressed archive exceeding 200 MiB after extraction", async () => {
  const dir = mkdtempSync(join(tmpdir(), "protokit-archive-"));
  try {
    writeFileSync(join(dir, "index.html"), Buffer.alloc(19 * 1024 * 1024));
    execFileSync(
      "tar",
      [
        "-czf",
        join(dir, "large.tgz"),
        "-C",
        dir,
        ...Array(11).fill("index.html"),
      ],
      {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
      },
    );
    await assert.rejects(
      extractArchive(file("large.tgz", readFileSync(join(dir, "large.tgz")))),
      /200 MiB/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("also enforces the extracted total limit for ZIP", async () => {
  const block = new Uint8Array(19 * 1024 * 1024);
  const entries: Record<string, Uint8Array> = {};
  for (let i = 0; i < 11; i++)
    entries[i === 0 ? "index.html" : `file-${i}.txt`] = block;
  await assert.rejects(
    extractArchive(file("large.zip", zipSync(entries))),
    /200 MiB/,
  );
});
