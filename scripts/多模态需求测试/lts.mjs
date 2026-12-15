import { hwRequest } from "./hw.mjs";
const host = () => `lts.${process.env.HWCLOUD_REGION}.myhuaweicloud.com`;
const P = () => process.env.HWCLOUD_PROJECT_ID;
export const listGroups = () => hwRequest("GET", host(), `/v2/${P()}/groups`);
export const listStreams = (g) => hwRequest("GET", host(), `/v2/${P()}/groups/${g}/streams`);
/** 查询日志：keywords 为全文关键字；时间为毫秒时间戳 */
export const queryLogs = (g, s, { start, end, keywords = "", limit = 50, desc = true }) =>
  hwRequest("POST", host(), `/v2/${P()}/groups/${g}/streams/${s}/content/query`, { body: { start_time: String(start), end_time: String(end), keywords, limit, is_desc: desc, is_count: false } });
