// 历史记录删除交互回归：真实转译 history.ts，驱动取消 / 成功 / 失败 / 防重入四条路径。
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ts = require("typescript");

const ROOT = path.join(__dirname, "..");
let failed = 0;
let passed = 0;
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? ` → ${detail}` : ""}`);
  }
}

function makePage(behavior) {
  let config;
  const calls = { delete: 0, errors: [], toasts: [], retries: 0 };
  const api = {
    getHistory: async () => ({ list: [], total: 0 }),
    deletePractice: async (id) => {
      calls.delete++;
      if (behavior === "fail") throw new Error("mock delete failed");
      if (behavior === "pending") return new Promise((resolve) => { calls.resolve = resolve; });
      return { ok: true, recordId: id, audioDeleted: true };
    },
    errorText: (e, fallback) => (e && e.message) || fallback,
    showCallError: (e, fallback) => calls.errors.push((e && e.message) || fallback),
  };
  const wx = {
    showModal(options) {
      if (behavior === "cancel") options.success({ confirm: false });
      else options.success({ confirm: true });
    },
    showToast(options) { calls.toasts.push(options); },
    navigateTo() {},
  };
  const sandbox = {
    exports: {}, module: { exports: {} }, console, Date, Set, Promise,
    require: (id) => {
      if (id.includes("utils/api")) return api;
      throw new Error(`未预期依赖: ${id}`);
    },
    wx,
    Page(c) { config = c; },
  };
  const source = fs.readFileSync(path.join(ROOT, "miniprogram/pages/history/history.ts"), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(js, sandbox, { filename: "history.ts" });

  const page = Object.create(config);
  page.data = JSON.parse(JSON.stringify(config.data));
  Object.assign(page, {
    alive: true,
    deleting: new Set(),
    setData(patch) { Object.assign(this.data, patch); },
  });
  page.data.sceneFilter = "all";
  page.data.list = [
    { _id: "r1", openid: "o1", status: "done", report: { totalScore: 70, dimensions: {} } },
    { _id: "r2", openid: "o1", status: "done", report: { totalScore: 80, dimensions: {} } },
  ];
  page.data.filtered = page.data.list.slice();
  page.data.total = 2;
  page.data.hasMore = false;
  page.onRetry = () => { calls.retries++; };
  return { page, calls };
}

(async () => {
  let env = makePage("cancel");
  await env.page.onDeleteItem({ currentTarget: { dataset: { id: "r1" } } });
  check("取消确认不调用删除且释放锁", env.calls.delete === 0 && env.page.deleting.size === 0);

  env = makePage("success");
  await env.page.onDeleteItem({ currentTarget: { dataset: { id: "r1" } } });
  check(
    "删除成功同步移除列表并重算趋势",
    env.calls.delete === 1 && env.page.data.list.length === 1 && env.page.data.total === 1 &&
      env.page.data.filtered.length === 1 && env.page.data.stats.count === 1,
    JSON.stringify({ calls: env.calls, data: env.page.data }),
  );
  check("成功路径释放删除锁", env.page.deleting.size === 0);

  env = makePage("fail");
  await env.page.onDeleteItem({ currentTarget: { dataset: { id: "r1" } } });
  check(
    "删除失败保留记录、给出反馈并允许重试",
    env.page.data.list.length === 2 && env.calls.errors.length === 1 && env.page.deleting.size === 0,
    JSON.stringify(env.calls),
  );

  env = makePage("pending");
  const first = env.page.onDeleteItem({ currentTarget: { dataset: { id: "r1" } } });
  await new Promise((resolve) => setImmediate(resolve));
  await env.page.onDeleteItem({ currentTarget: { dataset: { id: "r1" } } });
  check("重复点击只发起一次云端删除", env.calls.delete === 1, JSON.stringify(env.calls));
  env.calls.resolve({ ok: true, recordId: "r1", audioDeleted: true });
  await first;
  check("异步完成后释放防重入锁", env.page.deleting.size === 0);

  console.log(`\n结果：${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
