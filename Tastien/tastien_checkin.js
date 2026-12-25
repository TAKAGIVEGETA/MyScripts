/**
 * 塔斯汀微信小程序自动签到脚本 (Loon)
 *
 * 功能：
 * 1. http-request 模式：打开塔斯汀微信小程序时自动捕获并更新 user-token 及基础请求头
 * 2. cron 模式：查询会员信息 -> 动态获取当月签到 activityId -> 查询签到状态 -> 执行签到并通知
 *
 * 抓包分析接口（Host: sss-web.tastientech.com）：
 * - POST /api/minic/shop/intelligence/member/getMemberDetail/signAndPoint
 * - POST /api/minic/shop/intelligence/banner/c/list/sign
 * - POST /api/sign/member/signInfoV2
 * - POST /api/sign/member/signV2/sign
 */

const SCRIPT_NAME = "塔斯汀签到";
const STORE_KEY = "tastien_checkin_auth_v1";
const ACTIVITY_KEY = "tastien_checkin_activity_id_v1";
const BASE_URL = "https://sss-web.tastientech.com";

const DEFAULT_HEADERS = {
  channel: "1",
  version: "5.0.7",
  "content-type": "application/json",
  "user-agent":
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.65(0x18004132) NetType/WIFI Language/zh_CN",
  referer: "https://servicewechat.com/wx557473f23153a429/573/page-frame.html",
};

function getHeader(headers, name) {
  if (!headers) return "";
  const target = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === target) {
      return String(headers[k] || "");
    }
  }
  return "";
}

function readJson(key) {
  try {
    const raw = $persistentStore.read(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.log(`[${SCRIPT_NAME}] 读取缓存失败 (${key}): ${e}`);
    return null;
  }
}

function writeJson(key, value) {
  return $persistentStore.write(JSON.stringify(value), key);
}

function postJson(path, headers, bodyObj) {
  return new Promise((resolve, reject) => {
    $httpClient.post(
      {
        url: `${BASE_URL}${path}`,
        headers,
        body: JSON.stringify(bodyObj || {}),
      },
      (error, response, data) => {
        if (error) {
          reject(new Error(`网络错误: ${error}`));
          return;
        }
        if (!response || response.status < 200 || response.status >= 300) {
          reject(new Error(`HTTP 状态异常: ${response ? response.status : "unknown"}`));
          return;
        }
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(new Error(`JSON 解析失败: ${e.message}`));
        }
      }
    );
  });
}

function handleCaptureRequest() {
  const headers = $request.headers || {};
  const userToken = getHeader(headers, "user-token");

  if (!userToken) {
    console.log(`[${SCRIPT_NAME}] 请求中未找到 user-token，跳过保存`);
    $done({});
    return;
  }

  const prev = readJson(STORE_KEY) || {};
  const next = {
    userToken,
    version: getHeader(headers, "version") || prev.version || DEFAULT_HEADERS.version,
    channel: getHeader(headers, "channel") || prev.channel || DEFAULT_HEADERS.channel,
    grayShopId: getHeader(headers, "gray-shop-id") || prev.grayShopId || "",
    userAgent: getHeader(headers, "user-agent") || prev.userAgent || DEFAULT_HEADERS["user-agent"],
    referer: getHeader(headers, "referer") || prev.referer || DEFAULT_HEADERS.referer,
    updatedAt: Date.now(),
  };

  // 若同时命中了 signInfoV2 请求，顺便记录一下 activityId 作为兜底
  if ($request.body) {
    try {
      const reqBody = JSON.parse($request.body);
      if (reqBody && reqBody.activityId) {
        $persistentStore.write(String(reqBody.activityId), ACTIVITY_KEY);
      }
    } catch (_) {}
  }

  const isChanged = prev.userToken !== next.userToken;
  const ok = writeJson(STORE_KEY, next);

  if (ok) {
    console.log(`[${SCRIPT_NAME}] 凭证已${isChanged ? "更新" : "同步"} (version=${next.version})`);
    if (isChanged) {
      $notification.post(
        SCRIPT_NAME,
        "获取/更新凭证成功",
        "已自动保存塔斯汀小程序登录凭证，后续将按定时任务自动签到。"
      );
    }
  } else {
    console.log(`[${SCRIPT_NAME}] 写入持久化存储失败`);
  }

  $done({});
}

function buildHeaders(auth) {
  const headers = {
    ...DEFAULT_HEADERS,
    "user-token": auth.userToken,
    channel: auth.channel || DEFAULT_HEADERS.channel,
    version: auth.version || DEFAULT_HEADERS.version,
    "user-agent": auth.userAgent || DEFAULT_HEADERS["user-agent"],
    referer: auth.referer || DEFAULT_HEADERS.referer,
  };
  if (auth.grayShopId) {
    headers["gray-shop-id"] = auth.grayShopId;
  }
  return headers;
}

async function resolveActivityId(headers, memberInfo, auth) {
  const cachedId = Number($persistentStore.read(ACTIVITY_KEY) || 0) || null;
  const payload = {
    shopId: auth.grayShopId ? Number(auth.grayShopId) : undefined,
    nickName: memberInfo.nickName || "",
    phone: memberInfo.phone || "",
    gender: memberInfo.gender || 0,
  };

  try {
    const bannerRes = await postJson(
      "/api/minic/shop/intelligence/banner/c/list/sign",
      headers,
      payload
    );
    if (bannerRes && bannerRes.code === 200 && Array.isArray(bannerRes.result)) {
      const signItem =
        bannerRes.result.find((item) => item && item.jumpCode === "SIGN") ||
        bannerRes.result.find(
          (item) => item && typeof item.bannerName === "string" && item.bannerName.includes("签到")
        );

      if (signItem && signItem.jumpPara) {
        const para =
          typeof signItem.jumpPara === "string"
            ? JSON.parse(signItem.jumpPara)
            : signItem.jumpPara;
        if (para && para.activityId) {
          const activityId = Number(para.activityId);
          $persistentStore.write(String(activityId), ACTIVITY_KEY);
          console.log(
            `[${SCRIPT_NAME}] 动态获取当月签到活动成功: ${signItem.bannerName || ""} (activityId=${activityId})`
          );
          return activityId;
        }
      }
    }
  } catch (e) {
    console.log(`[${SCRIPT_NAME}] 动态获取 activityId 失败，尝试使用缓存: ${e.message}`);
  }

  return cachedId;
}

function formatRewards(rewardInfoList) {
  if (!Array.isArray(rewardInfoList) || rewardInfoList.length === 0) {
    return "无额外奖励";
  }
  return rewardInfoList
    .map((r) => {
      if (r.rewardName) return r.rewardName;
      if (r.point) return `${r.point}积分`;
      return "未知奖励";
    })
    .join("、");
}

async function handleCheckin() {
  const auth = readJson(STORE_KEY);
  if (!auth || !auth.userToken) {
    const msg = "未找到登录凭证，请先开启脚本并打开一次「塔斯汀+」微信小程序。";
    console.log(`[${SCRIPT_NAME}] ${msg}`);
    $notification.post(SCRIPT_NAME, "缺少登录凭证", msg);
    $done();
    return;
  }

  const headers = buildHeaders(auth);

  try {
    // 1. 获取会员信息与积分，同时校验 token 有效性
    const detailRes = await postJson(
      "/api/minic/shop/intelligence/member/getMemberDetail/signAndPoint",
      headers,
      {}
    );

    if (!detailRes || detailRes.code !== 200 || !detailRes.result || !detailRes.result.memberInfo) {
      const errMsg = (detailRes && detailRes.msg) || `code=${detailRes ? detailRes.code : "unknown"}`;
      console.log(`[${SCRIPT_NAME}] 获取会员信息失败: ${errMsg}`);
      $notification.post(
        SCRIPT_NAME,
        "凭证可能已失效",
        `获取会员信息失败（${errMsg}），请重新打开塔斯汀小程序刷新凭证。`
      );
      $done();
      return;
    }

    const memberInfo = detailRes.result.memberInfo;
    const nickName = memberInfo.nickName || "会员";
    const memberPhone = memberInfo.phone || memberInfo.phoneEncrypted || "";
    const currentPoint =
      detailRes.result.myPoint && detailRes.result.myPoint.point !== undefined
        ? detailRes.result.myPoint.point
        : "-";

    // 2. 动态获取当月签到 activityId
    const activityId = await resolveActivityId(headers, memberInfo, auth);
    if (!activityId) {
      const msg = "未能获取当月签到活动 ID，请打开一次小程序签到页同步活动信息。";
      console.log(`[${SCRIPT_NAME}] ${msg}`);
      $notification.post(SCRIPT_NAME, "未找到签到活动", msg);
      $done();
      return;
    }

    // 3. 查询今日签到状态
    const infoRes = await postJson("/api/sign/member/signInfoV2", headers, { activityId });
    if (!infoRes || infoRes.code !== 200 || !infoRes.result) {
      const errMsg = (infoRes && infoRes.msg) || `code=${infoRes ? infoRes.code : "unknown"}`;
      throw new Error(`查询签到状态失败: ${errMsg}`);
    }

    const activityName =
      (infoRes.result.activityInfo && infoRes.result.activityInfo.name) || `活动#${activityId}`;
    const signMemberInfo = infoRes.result.signMemberInfo || {};

    if (signMemberInfo.todaySign) {
      const days = signMemberInfo.continuousNum || 0;
      const nextHint =
        signMemberInfo.rewardName && signMemberInfo.rewardNeedDays
          ? `，再签 ${signMemberInfo.rewardNeedDays} 天得「${signMemberInfo.rewardName}」`
          : "";
      const summary = `账号：${nickName} | 当前积分：${currentPoint}\n${activityName}：今日已签到（连签 ${days} 天${nextHint}）`;
      console.log(`[${SCRIPT_NAME}] ${summary}`);
      $notification.post(SCRIPT_NAME, "今日已签到", summary);
      $done();
      return;
    }

    // 4. 执行签到
    const signRes = await postJson("/api/sign/member/signV2/sign", headers, {
      activityId,
      memberName: nickName,
      memberPhone,
    });

    if (!signRes || signRes.code !== 200 || !signRes.result) {
      const errMsg = (signRes && signRes.msg) || `code=${signRes ? signRes.code : "unknown"}`;
      throw new Error(`执行签到失败: ${errMsg}`);
    }

    const continuousNum = signRes.result.continuousNum || 1;
    const rewardText = formatRewards(signRes.result.rewardInfoList);

    // 签到后再查一次积分（失败不影响主流程）
    let latestPoint = currentPoint;
    try {
      const afterDetail = await postJson(
        "/api/minic/shop/intelligence/member/getMemberDetail/signAndPoint",
        headers,
        {}
      );
      if (
        afterDetail &&
        afterDetail.code === 200 &&
        afterDetail.result &&
        afterDetail.result.myPoint &&
        afterDetail.result.myPoint.point !== undefined
      ) {
        latestPoint = afterDetail.result.myPoint.point;
      }
    } catch (_) {}

    const summary = `账号：${nickName} | 当前积分：${latestPoint}\n${activityName}：连签第 ${continuousNum} 天，获得「${rewardText}」`;
    console.log(`[${SCRIPT_NAME}] 签到成功 - ${summary}`);
    $notification.post(SCRIPT_NAME, "签到成功", summary);
    $done();
  } catch (err) {
    console.log(`[${SCRIPT_NAME}] 运行异常: ${err.message}`);
    $notification.post(SCRIPT_NAME, "签到失败", err.message);
    $done();
  }
}

if (typeof $request !== "undefined") {
  handleCaptureRequest();
} else {
  handleCheckin();
}
