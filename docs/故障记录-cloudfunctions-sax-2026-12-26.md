# 面镜云函数 `145 code exit unexpected` 根因与修复（2026-12-26）

## 现象

真机上传简历进入深度面试，前端报：

`errCode: -504002 functions execute fail`，随后提示「原文件自动清理失败，请稍后重试」。
开发者工具 Console 原始 errMsg：

`errMsg: 145 code exit unexpected`（parseResume 与 deepSession 均在初始化后几秒退出）。

## 根因

- 2026-12-18 官方依赖 `sax@2.0.0` 发布，不兼容 Node.js 16 运行时；`wx-server-sdk ~2.6.3` 间接依赖 `sax` 未锁主版本。
- 2026-12-21 通过 `--remote-npm-install` 重新部署的云函数在云端重新安装依赖，装到了 `sax@2.0.0`；Nodejs16.13 运行时加载 `wx-server-sdk` 时初始化阶段直接崩溃，业务代码未执行，因此日志无业务堆栈。
- 云端下载 `parseResume/node_modules/sax/package.json` 实测版本为 **2.0.0**，确认命中该问题。

## 修复

1. 全量 18 个云函数的 `package.json` 增加：

```json
"overrides": { "sax": "1.8.1" }
```

2. 重新生成各函数 `package-lock.json`，将 `node_modules/sax` 锁定为 **1.8.1**（实测 `npm install --package-lock-only` 后 grep 均为 1.8.1）。
3. 对 2026-12-21 重新部署过的 7 个函数在本地 `npm install --omit=dev`（得到本地 `node_modules/sax@1.8.1`）后，**不使用 `--remote-npm-install`** 上传本地依赖包：
   - `parseResume`、`deepSession`、`genQuestions`、`genDeepQuestions`、`deletePractice`、`updateTranscript`、`asr`
   - 上传成功（fileCount 约 6500–7400，packSize 约 19.6–27.7MB）。
4. 回读确认：云端 `parseResume/node_modules/sax/package.json` 版本为 **1.8.1**（复测通过条件）。

## 注意

- 其余 11 个云函数已同步修改 `package.json` 与 `package-lock.json`（sax 1.8.1），但本次未重新上传；如后续云端重装依赖或重新部署，它们会使用锁定后的 1.8.1。
- 后续部署面镜云函数：优先本地 `npm install --omit=dev` 后上传本地依赖，或确保云端安装时读取已修正的 `package-lock.json`；不要再让云端自行安装未锁定的 `sax`。