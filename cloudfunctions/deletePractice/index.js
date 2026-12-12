// 删除本人练习记录及关联音频（国赛隐私闭环补强）
// 安全：云函数使用管理员权限，必须先以服务端 OPENID 做归属校验，禁止只凭 recordId 删除。
const cloud = require("wx-server-sdk");

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const MAX_RECORD_ID_LEN = 128;

function isAlreadyAbsent(value) {
  const message = String(
    (value && (value.errMsg || value.errmsg || value.message)) || value || "",
  );
  return /not\s*found|not\s*exist|does\s*not\s*exist|no\s*such\s*key|nosuchkey|文件不存在|文件已删除|对象不存在|资源不存在/i.test(message);
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) return { ok: false, error: "未登录" };

  const recordId = typeof event?.recordId === "string" ? event.recordId.trim() : "";
  if (!recordId || recordId.length > MAX_RECORD_ID_LEN) {
    return { ok: false, error: "记录编号无效" };
  }

  let audioDeleted = false;
  try {
    // 查询条件同时包含 _id 与 openid；对他人的记录统一返回不可删除，避免探测记录是否存在。
    const owned = await db
      .collection("practices")
      .where({ _id: recordId, openid: OPENID })
      .limit(1)
      .get();
    const record = owned.data && owned.data[0];
    if (!record) return { ok: false, error: "记录不存在或无删除权限" };

    const audioFileID = typeof record.audioFileID === "string" ? record.audioFileID.trim() : "";
    if (audioFileID) {
      try {
        const deleted = await cloud.deleteFile({ fileList: [audioFileID] });
        const item = deleted && Array.isArray(deleted.fileList) ? deleted.fileList[0] : null;
        if (!item || (Number(item.status) !== 0 && !isAlreadyAbsent(item))) {
          return { ok: false, error: "音频删除失败，记录仍保留，请稍后重试", audioDeleted: false };
        }
        // 首次删除成功，或上次已删但数据库失败后的幂等重试，都允许继续删记录。
        audioDeleted = true;
      } catch (e) {
        if (!isAlreadyAbsent(e)) {
          console.warn("删除练习音频失败:", String((e && (e.errMsg || e.message)) || e));
          return { ok: false, error: "音频删除失败，记录仍保留，请稍后重试", audioDeleted: false };
        }
        audioDeleted = true;
      }
    }

    const removed = await db.collection("practices").doc(recordId).remove();
    if (!removed.stats || Number(removed.stats.removed) !== 1) {
      return {
        ok: false,
        error: audioDeleted ? "音频已删除，记录删除失败，请直接重试" : "记录删除失败，请稍后重试",
        audioDeleted,
      };
    }
    return { ok: true, recordId, audioDeleted };
  } catch (e) {
    console.warn("删除练习记录失败:", String((e && (e.errMsg || e.message)) || e));
    return {
      ok: false,
      error: audioDeleted ? "音频已删除，记录删除失败，请直接重试" : "删除失败，请稍后重试",
      audioDeleted,
    };
  }
};
