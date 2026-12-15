// 多模态需求测试的路径与区域：NAVOS_REGION=cn 为国内版（test02），否则海外版（test01）
import { fileURLToPath } from "node:url";
export const CN = process.env.NAVOS_REGION === "cn";
/** 自动化测试项目根目录 */
export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** 本区域的结果目录：结果/多模态需求测试/{国内版|海外版}/ */
export const RES = ROOT + "结果/多模态需求测试/" + (CN ? "国内版/" : "海外版/");
export const REGION_TAG = CN ? "cn" : "global";
export const HOME_URL = CN ? "https://navos-mind-web-gz.tec-do.com/1700/assistant/home" : "https://navos-mind-web.tec-do.com/1600/assistant/home";
export const SCRIPTS = "scripts/多模态需求测试/";
