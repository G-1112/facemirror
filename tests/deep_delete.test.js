const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const session = read("cloudfunctions/deepSession/index.js");
const api = read("miniprogram/utils/api.ts");
const resume = read("miniprogram/pages/resume/resume.ts");
const reportTs = read("miniprogram/pages/deep-report/deep-report.ts");
const reportWxml = read("miniprogram/pages/deep-report/deep-report.wxml");
let passed = 0;

function check(name, condition, detail = "") {
  assert.ok(condition, `${name}${detail ? `: ${detail}` : ""}`);
  console.log(`  ✓ ${name}`);
  passed++;
}

console.log("\n深度面试删除 · 源码链路回归");
check("API 删除动作路由到 deepSession", /export function deleteDeepSession[\s\S]*?call\("deepSession",\s*\{ action: "delete", interviewId \}\)/.test(api));
check("上传解析成功后保存 resumeFileID", /resumeFileID:\s*(?:upload\.fileID|uploadedFileID)/.test(resume));
check("创建与更新均携带简历文件 ID", /createDeepSession\(this\.data\.resumeFileID\)/.test(resume) && /updateDeepSession\(\{[\s\S]*?resumeFileID:\s*this\.data\.resumeFileID/.test(resume));
check("创建时校验文件归属并持久化", /action === "create"[\s\S]*?checkedResumeFileID\(event\.resumeFileID, OPENID\)[\s\S]*?resumeFileID,/.test(session));
const deleteBlock = session.split('action === "delete"')[1] || "";
check("删除链路先清理文件再移除数据库记录", session.includes("async function deleteOwnedResumeFiles") && deleteBlock.includes("deleteOwnedResumeFiles(fileIDs)") && deleteBlock.indexOf("deleteOwnedResumeFiles(fileIDs)") < deleteBlock.indexOf('.doc(doc._id).remove()'));
check("删除支持文件不存在的幂等重试", session.includes("isAlreadyAbsent") && deleteBlock.includes("resumeDeleted"));
check("解析失败可清理未绑定简历", /export function deleteResumeFile[\s\S]*?action: "deleteResume"/.test(api) && /catch[\s\S]*?cleanupResumeFile\(uploadedFileID\)/.test(resume));
check("替换简历后保留历史文件清单", /resumeFileIDs:\s*resumeFileID \? \[resumeFileID\] : \[\]/.test(session) && /patch\.resumeFileIDs\s*=/.test(session));
check("独立清理解析失败文件仍校验归属", /action === "deleteResume"[\s\S]*?checkedResumeFileID\(event\.resumeFileID, OPENID\)/.test(session));
check("报告页有不可恢复确认与删除入口", reportTs.includes("将删除面试记录及已关联的简历原文件") && /bindtap="onDelete"/.test(reportWxml));
check("失败后恢复防重入且成功返回简历页", /catch[\s\S]*?deleting:\s*false[\s\S]*?showCallError/.test(reportTs) && reportTs.includes('wx.reLaunch({ url: "/pages/resume/resume" })'));
check("未用 disabled 代替业务防重入", !/disabled\s*=/.test(reportWxml) && reportTs.includes("if (this.data.deleting)"));
console.log(`\n深度删除链路检查通过：${passed} 项`);
