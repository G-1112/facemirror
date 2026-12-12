/**
 * 云函数本地测试桩：mock `wx-server-sdk`，让云函数逻辑可在 Node 中直接单测。
 *
 * 用法：
 *   const { loadFunction, resetMocks } = require("./harness");
 *   const fn = loadFunction("submitPractice", { OPENID: "o1" });
 *   const res = await fn({ scene: "interview", questionText: "x" });
 *
 * 设计：不依赖任何第三方测试框架，用 node:assert 即可断言，保证离线可复现。
 */
const path = require("path");
const Module = require("module");

// Module._load 常驻补丁的共享引用（见 loadFunction 内注释）：
// activeCloudMock = 当前测试的 wx-server-sdk mock；activeModules = 当前 npm 依赖桩表。
let activeCloudMock = null;
let activeModules = null;

/** 简易内存「集合」 */
function makeCollection(store, name, state) {
  /**
   * ★ 模拟「集合不存在」（2026-10-27 新增）。
   * 真实云开发访问未创建的集合时抛 -502005。
   * 用法：state.missingCollections = new Set(["interviews"]);
   * ⚠️ 错误必须挂在 **异步操作**（get/update/set/add）上而不是 collection() 本身，
   *    因为真实 SDK 也是在发请求时才失败 —— 挂在 collection() 会让同步抛出，
   *    与真实行为不一致，可能测错分支。
   */
  const checkExists = () => {
    if (state && state.missingCollections && state.missingCollections.has(name)) {
      const err = new Error("collection is not exists");
      err.errCode = -502005;
      err.errMsg =
        "cloud.callFunction:fail errCode -502005 errMsg: request:fail document collection " +
        name +
        " is not exist";
      throw err;
    }
  };

  if (!store[name]) store[name] = [];
  const coll = store[name];

  const matches = (doc, where) =>
    Object.entries(where || {}).every(([k, v]) => {
      if (v && typeof v === "object") {
        // 比较操作符：gte / lte / gt / lt / ne
        if ("__gte" in v) return Number(doc[k]) >= v.__gte;
        if ("__lte" in v) return Number(doc[k]) <= v.__lte;
        if ("__gt" in v) return Number(doc[k]) > v.__gt;
        if ("__lt" in v) return Number(doc[k]) < v.__lt;
        if ("__ne" in v) return doc[k] !== v.__ne;
      }
      return doc[k] === v;
    });

  return {
    where(cond) {
      return {
        limit(n) {
          return {
            async get() {
              checkExists();
              return { data: coll.filter((d) => matches(d, cond)).slice(0, n) };
            },
          };
        },
        async count() {
          checkExists();
          return { total: coll.filter((d) => matches(d, cond)).length };
        },
        orderBy() {
          return this;
        },
        skip() {
          return this;
        },
        async get() {
          checkExists();
          return { data: coll.filter((d) => matches(d, cond)) };
        },
      };
    },
    doc(id) {
      return {
        async get() {
          checkExists();
          const d = coll.find((x) => x._id === id);
          return { data: d ? { ...d } : null };
        },
        async update({ data }) {
          checkExists();
          const d = coll.find((x) => x._id === id);
          if (!d) return { stats: { updated: 0 } };
          for (const [k, v] of Object.entries(data)) {
            // 支持原子指令 { __inc: n }、字段删除 { __remove: true }、整体覆盖 { __set: v }
            if (v && typeof v === "object" && "__inc" in v) {
              d[k] = (d[k] || 0) + v.__inc;
            } else if (v && typeof v === "object" && "__remove" in v) {
              delete d[k];
            } else if (v && typeof v === "object" && "__set" in v) {
              d[k] = v.__set; // _.set = 整体替换，不展开点路径
            } else {
              d[k] = v;
            }
          }
          return { stats: { updated: 1 } };
        },
        async remove() {
          checkExists();
          if (state.removeError) throw new Error("mock database remove failed");
          const index = coll.findIndex((x) => x._id === id);
          if (index < 0) return { stats: { removed: 0 } };
          coll.splice(index, 1);
          return { stats: { removed: 1 } };
        },
        // doc().set()：upsert（存在则更新，不存在则创建），支持原子指令
        async set({ data }) {
          checkExists();
          let d = coll.find((x) => x._id === id);
          if (!d) {
            d = { _id: id };
            coll.push(d);
          }
          for (const [k, v] of Object.entries(data)) {
            if (v && typeof v === "object" && "__inc" in v) {
              d[k] = (d[k] || 0) + v.__inc;
            } else if (v && typeof v === "object" && "__remove" in v) {
              delete d[k];
            } else {
              d[k] = v;
            }
          }
          return { stats: { updated: 1 } };
        },
      };
    },
    async add({ data }) {
      checkExists();
      const _id = `id_${coll.length + 1}_${Math.random().toString(36).slice(2, 8)}`;
      coll.push({ _id, ...data });
      return { _id };
    },
    orderBy() {
      return this;
    },
    limit() {
      return this;
    },
    async get() {
      checkExists();
      return { data: [...coll] };
    },
  };
}

/** 构造一次 mock 环境（每次调用 loadFunction 前重置） */
function resetMocks(state) {
  state.store = {};
  state.openid = "";
  state.sent = [];
  state.warnings = [];
  state.deletedFiles = [];
  state.deleteFileError = false;
  state.deleteFileNotFound = false;
  state.removeError = false;
  // missingCollections：模拟「集合未创建」（访问时抛 -502005）
  state.missingCollections = new Set();
  // modules：npm 依赖桩（如 "pdf-parse"），key 为模块名，value 为 require 返回值
  state.modules = {};
}

/**
 * 加载指定云函数模块，返回其 main 函数。
 * @param {string} fnName 云函数目录名
 * @param {object} opts { OPENID }
 */
function loadFunction(fnName, opts = {}) {
  const state = {
    store: {},
    openid: opts.OPENID || "",
    sent: [],
    warnings: [],
    deletedFiles: [],
    deleteFileError: false,
    deleteFileNotFound: false,
    removeError: false,
    // 模拟「集合未创建」：测试里 state.missingCollections.add("interviews")
    missingCollections: new Set(),
    // npm 依赖桩：state.modules["pdf-parse"] = async (buf) => ({ text: "..." })
    //   顶层 require 的模块（如 ./llm）必须在 loadFunction 前预置：
    //   loadFunction(fnName, { OPENID, modules: { "./llm": { callLLM: async () => "..." } } })
    //   —— 加载后再补 state.modules 对顶层 require 无效（模块已被真实实现缓存）。
    modules: opts.modules || {},
  };

  const dbCommand = {
    inc: (n) => ({ __inc: n }),
    remove: () => ({ __remove: true }),
    // ★set 指令（2026-10-30 新增）：deepSession/deepAnalyze 用 _.set() 整体覆盖
    //   null 初始化的对象字段（修复 -502001 Cannot create field）。mock 必须对齐。
    set: (v) => ({ __set: v }),
    // 比较操作符（真实云开发 db.command 支持）
    gte: (n) => ({ __gte: n }),
    lte: (n) => ({ __lte: n }),
    gt: (n) => ({ __gt: n }),
    lt: (n) => ({ __lt: n }),
    ne: (n) => ({ __ne: n }),
  };

  const cloudMock = {
    DYNAMIC_CURRENT_ENV: "test-env",
    init() {},
    database() {
      const api = {
        command: dbCommand,
        collection: (name) => makeCollection(state.store, name, state),
      };
      return api;
    },
    getWXContext() {
      return { OPENID: state.openid };
    },
    async deleteFile({ fileList }) {
      if (state.deleteFileError) {
        const e = new Error("mock storage delete failed");
        e.errMsg = "cloud.deleteFile:fail mock storage delete failed";
        throw e;
      }
      const files = Array.isArray(fileList) ? fileList : [];
      state.deletedFiles.push(...files);
      if (state.deleteFileNotFound) {
        return { fileList: files.map((fileID) => ({ fileID, status: -1, errMsg: "file not exist" })) };
      }
      return { fileList: files.map((fileID) => ({ fileID, status: 0, errMsg: "" })) };
    },
    async getTempFileURL({ fileList }) {
      return { fileList: fileList.map((f) => ({ fileID: f, tempFileURL: `https://cdn/${f}` })) };
    },
    // 云存储下载：state.fileContents[fileID] 可注入测试内容（Buffer/string），
    // 未注入时返回一段默认材料文本，保证 genQuestions 主链路可测
    async downloadFile({ fileID }) {
      const injected = state.fileContents && state.fileContents[fileID];
      const content =
        injected !== undefined
          ? injected
          : "我在 XX 项目中负责后端架构，QPS 提升 40%，使用 FastAPI 与 Redis。";
      return { fileContent: Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf-8") };
    },
    openapi: {
      security: {
        // state.msgSecSuggest 可配置（默认 pass），用于测试违规拒绝路径
        // state.msgSecError 可配置为错误码字符串 → 桩会抛异常（模拟平台接口不可用）
        //   典型值："61010"（用户访问记录超时）/ "45009"（每日配额）/ "-604101"（权限未生效）
        async msgSecCheck() {
          if (state.msgSecError) {
            const e = new Error("service unavailable");
            e.errCode = state.msgSecError;
            e.errMsg =
              "openapi.security.msgSecCheck:fail system error: error code: " + state.msgSecError;
            throw e;
          }
          return { result: { suggest: state.msgSecSuggest || "pass" } };
        },
      },
      subscribeMessage: {
        // state.subscribeError 可配置为错误消息 → 桩会抛异常（模拟订阅消息发送失败）
        //   典型值："user refuse to accept the msg"（用户点「拒绝」，属正常分支）
        //   其他值（如 "template id is invalid"）→ 真故障分支
        async send(payload) {
          if (state.subscribeError) {
            const e = new Error(state.subscribeError);
            e.errMsg = "openapi.subscribeMessage.send:fail " + state.subscribeError;
            throw e;
          }
          state.sent.push(payload);
          return { errCode: 0 };
        },
      },
    },
  };

  const fnPath = path.resolve(__dirname, "..", fnName, "index.js");
  // 云函数目录下的共享模块（如 sec-check.js）也必须在桩生效期间加载，
  // 否则它们会拿到真实的 wx-server-sdk（未安装 → require 失败），
  // 或者拿到上一个测试残留的模块实例（桩不生效 → 断言假红/假绿）。
  const secCheckPath = path.resolve(__dirname, "..", fnName, "sec-check.js");

  // 拦截 require("wx-server-sdk")
  const origResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (request === "wx-server-sdk") return "wx-server-sdk";
    return origResolve.call(this, request, ...rest);
  };
  // npm 依赖桩（pdf-parse 等）：函数可能在「调用时」才 require（如 parseResume 的
  // extractPdfText 在 main() 内部 require），因此 Module._load 补丁必须常驻、
  // 不能随 loadFunction 返回而卸载 —— 改为模块级安装一次，通过共享引用
  // activeModules 切换当前测试的桩表；否则 finally 恢复后调用期 require 走
  // 真实模块 →「组件未安装」假分支（2026-10-27 实测踩坑）。
  if (!Module.__facemirrorStubPatched) {
    Module.__facemirrorStubPatched = true;
    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
      if (request === "wx-server-sdk" && activeCloudMock) return activeCloudMock;
      // npm 依赖桩：pdf-parse 等三方包未本地安装也能测其分支
      if (activeModules && Object.prototype.hasOwnProperty.call(activeModules, request)) {
        return activeModules[request];
      }
      return origLoad.call(this, request, ...rest);
    };
  }
  activeCloudMock = cloudMock;
  activeModules = state.modules;

  delete require.cache[fnPath];
  delete require.cache[secCheckPath];
  let mod;
  try {
    mod = require(fnPath);
  } finally {
    Module._resolveFilename = origResolve;
  }

  return { main: mod.main, state };
}

module.exports = { loadFunction, resetMocks };
