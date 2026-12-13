/**
 * 文档链接与口径检查（面镜）。
 *
 * 1. 扫描 README.md、小程序项目档案.md、docs/**\/*.md 中的相对图片/链接，检查文件是否存在；
 * 2. 扫描当前口径文档里不应再出现的旧数字（581 断言 / 17 场景 / 132 断言）。
 *
 * 历史文档（评分清单、真机清单）通过白名单排除。
 *
 * 用法：node scripts/check_docs.js [--strict]
 * 退出码：0 通过；1 有失效链接或（strict 下）旧口径。
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const strict = process.argv.includes("--strict");

const HISTORY_WHITELIST = [
  "docs/国赛评分与优化清单.md",
  "docs/B-真机实测清单.md",
  "docs/B-真机攻坚手册.md",
];

const STALE = [
  { label: "581 条断言", re: /581\s*条断言/ },
  { label: "17 场景 / 132 断言", re: /17\s*场景\s*\/\s*132\s*断言/ },
  { label: "591 条断言", re: /591\s*条断言/ },
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith(".md")) out.push(full);
  }
  return out;
}

const IMAGE = /!\[[^\]]*\]\(([^)\s]+)\)/g;
const LINK = /(?<!!)\[[^\]]+\]\(([^)\s]+)\)/g;

const files = [
  path.join(ROOT, "README.md"),
  path.join(ROOT, "小程序项目档案.md"),
  ...walk(path.join(ROOT, "docs")),
].filter((f) => fs.existsSync(f));

let linkProblems = [];
let staleHits = [];

for (const file of files) {
  const rel = path.relative(ROOT, file).replace(/\\/g, "/");
  const text = fs.readFileSync(file, "utf8");
  for (const re of [IMAGE, LINK]) {
    let m;
    while ((m = re.exec(text)) !== null) {
      const target = m[1];
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      const clean = target.split("#")[0];
      if (!clean) continue;
      const candidates = [path.resolve(path.dirname(file), clean), path.resolve(ROOT, clean)];
      if (!candidates.some((c) => fs.existsSync(c))) {
        const line = text.slice(0, m.index).split("\n").length;
        linkProblems.push(`${rel}:${line} 缺失 ${target}`);
      }
    }
  }
  if (!HISTORY_WHITELIST.includes(rel)) {
    for (const { label, re } of STALE) {
      const hit = re.exec(text);
      if (hit) {
        const line = text.slice(0, hit.index).split("\n").length;
        staleHits.push(`${rel}:${line} 仍含旧口径「${label}」`);
      }
    }
  }
}

console.log(`检查 ${files.length} 份文档`);
if (linkProblems.length) {
  console.log(`\n[FAIL] 失效链接 ${linkProblems.length} 处：`);
  linkProblems.forEach((p) => console.log("  - " + p));
} else {
  console.log("[OK] 相对链接与图片全部存在");
}

if (staleHits.length) {
  console.log(`\n[${strict ? "FAIL" : "WARN"}] 旧口径 ${staleHits.length} 处：`);
  staleHits.forEach((p) => console.log("  - " + p));
} else {
  console.log("[OK] 当前口径文档未发现旧数字");
}

process.exit(linkProblems.length || (strict && staleHits.length) ? 1 : 0);
