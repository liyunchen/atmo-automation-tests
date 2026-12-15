// 华为云 AK/SK（SDK-HMAC-SHA256）签名请求，只用于 LTS 只读查询。凭证来自环境变量。
import crypto from "node:crypto";
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

export async function hwRequest(method, host, path, { query = {}, body } = {}) {
  const ak = process.env.HWCLOUD_AK_ID, sk = process.env.HWCLOUD_AK_SECRET;
  const bodyStr = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  const date = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const headers = { "content-type": "application/json", host, "x-sdk-date": date };
  const names = Object.keys(headers).sort();
  const canonUri = (path.endsWith("/") ? path : path + "/").split("/").map((p) => enc(decodeURIComponent(p))).join("/");
  const canonQuery = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(String(query[k]))}`).join("&");
  const canonHeaders = names.map((n) => `${n}:${headers[n].trim()}\n`).join("");
  const signedHeaders = names.join(";");
  const canonReq = [method, canonUri, canonQuery, canonHeaders, signedHeaders, sha(bodyStr)].join("\n");
  const sts = `SDK-HMAC-SHA256\n${date}\n${sha(canonReq)}`;
  const sig = crypto.createHmac("sha256", sk).update(sts).digest("hex");
  const auth = `SDK-HMAC-SHA256 Access=${ak}, SignedHeaders=${signedHeaders}, Signature=${sig}`;
  const qs = canonQuery ? "?" + canonQuery : "";
  const res = await fetch(`https://${host}${path}${qs}`, { method, headers: { "Content-Type": "application/json", "X-Sdk-Date": date, Authorization: auth }, body: bodyStr || undefined, signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}
