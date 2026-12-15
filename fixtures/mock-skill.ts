/**
 * Skill 体系桩
 *
 * 数据来源（本次从 navos-mind 拉取的新代码）：
 *   - apps/web/src/views/Assistant/skill/config/officialSkill.ts   HIDDEN_SKILL_KEYS / PLUGIN_SKILL_SERVICE_IDS
 *   - apps/web/src/views/Assistant/skill/config/categoryIcons.ts   9 大分类
 *   - apps/web/src/composables/useSkillUpdate.ts                    版本检测策略（不一致即可更新，老技能 1.0.0 兜底）
 *   - apps/web/src/services/skill.ts                               /skill/list /search /detail
 *   - extensions/navos/openclaw.plugin.json                        navos_adaccount_list 工具
 */

// ---- 内置 Skill 全集（与服务端计费口径对齐，参考 积分扣减逻辑梳理.md / PRD §4）----
export interface BuiltinSkill {
  key: string;
  tcId: string;
  label: string;
  dispatchable: boolean;
  billing: { kind: "fixed" | "tiered" | "per_page" | "per_unit" | "free"; unitCost: number };
}

export const ALL_BUILTIN_SKILLS: BuiltinSkill[] = [
  { key: "web_search", tcId: "TC-SKM-002", label: "Web Search", dispatchable: true, billing: { kind: "fixed", unitCost: 5 } },
  { key: "web_fetch", tcId: "TC-SKM-003", label: "Web Fetch", dispatchable: true, billing: { kind: "fixed", unitCost: 3 } },
  { key: "document_parser", tcId: "TC-SKM-004", label: "Document Parser", dispatchable: true, billing: { kind: "per_page", unitCost: 5 } },
  { key: "chart_generator", tcId: "TC-SKM-005", label: "Chart Generator", dispatchable: true, billing: { kind: "fixed", unitCost: 20 } },
  { key: "ppt_generator", tcId: "TC-SKM-006", label: "PPT Generator", dispatchable: true, billing: { kind: "per_page", unitCost: 200 } },
  { key: "excel_generator", tcId: "TC-SKM-007", label: "Excel Generator", dispatchable: true, billing: { kind: "fixed", unitCost: 100 } },
  { key: "image_generator", tcId: "TC-SKM-008", label: "Image Generator", dispatchable: true, billing: { kind: "tiered", unitCost: 100 } },
  { key: "video_generator", tcId: "TC-SKM-009", label: "Video Generator", dispatchable: true, billing: { kind: "tiered", unitCost: 500 } },
  { key: "file_system", tcId: "TC-SKM-010", label: "File System", dispatchable: true, billing: { kind: "free", unitCost: 0 } },
];

// ---- 9 大分类（categoryIcons.ts 简体中文键）----
export const SKILL_CATEGORIES = [
  "创作",
  "学术教育",
  "财务金融",
  "开发技术",
  "自媒体营销",
  "法律",
  "生活",
  "通用基础",
  "傅盛三万同款",
] as const;

// ---- 前端隐藏 skill（officialSkill.ts HIDDEN_SKILL_KEYS）----
export const HIDDEN_SKILL_KEYS = new Set<string>([
  "mcporter",
  "create-skill",
  "find-skill",
  "web-extract",
  "qqbot",
]);

// ---- 插件内置 skill serviceId（officialSkill.ts PLUGIN_SKILL_SERVICE_IDS）----
export const PLUGIN_SKILL_SERVICE_IDS = new Set<string>([
  "17751002156731661", // feishu（国内）
  "17751014504449656", // wecom（国内）
  "17751872973147498", // feishu（海外）
  "17751870568542639", // wecom（海外）
]);

export interface SkillListItem {
  skill_id: number;
  title: string;
  skillKey: string;
  brief_intro: string;
  category: string;
  developer: string;
  core_features: string;
  applicable_scenarios: string;
  cover_url: string;
  created_at: string;
  serviceId?: string;
  min_client_version?: string;
}

export interface LocalSkillItem {
  skillKey: string;
  enabled: boolean;
  serviceId: string;
  version: string | undefined;
  bundled: boolean;
}

/** 过滤掉前端隐藏 skill。 */
export function filterVisibleSkills(skills: SkillListItem[]): SkillListItem[] {
  return skills.filter((s) => !HIDDEN_SKILL_KEYS.has(s.skillKey));
}

/**
 * 版本检测：与 useSkillUpdate.ts 一致 —
 *   - 仅检测 enabled 且非 bundled、有 serviceId 的技能
 *   - 老技能无 version 以 1.0.0 兜底
 *   - 服务端版本字符串与本地不完全一致即视为可更新（不做 semver 归一）
 */
const SKILL_FALLBACK_VERSION = "1.0.0";
export function computeUpdatableMap(
  local: LocalSkillItem[],
  server: Map<string, { version?: string; status: number }>,
): Map<string, string> {
  const updatable = new Map<string, string>();
  for (const skill of local) {
    if (!skill.enabled || skill.bundled || !skill.serviceId) continue;
    const localVersion = skill.version ?? SKILL_FALLBACK_VERSION;
    const serverVersion = server.get(skill.serviceId)?.version;
    if (serverVersion && serverVersion !== localVersion) {
      updatable.set(skill.skillKey, serverVersion);
    }
  }
  return updatable;
}

/**
 * 客户端版本兼容性：当前客户端版本 >= min_client_version 才能安装。
 * 简易 semver 比较（仅取 major.minor.patch 数值段）。
 */
export function isClientVersionCompatible(current: string, minRequired: string): boolean {
  const parse = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0);
  const [a1 = 0, a2 = 0, a3 = 0] = parse(current);
  const [b1 = 0, b2 = 0, b3 = 0] = parse(minRequired);
  if (a1 !== b1) return a1 > b1;
  if (a2 !== b2) return a2 > b2;
  return a3 >= b3;
}

/**
 * Skill i18n 解析：缺失语言回退中文，不展示 key。
 */
const SKILL_I18N: Record<string, { "zh-CN": string; "en-US"?: string }> = {
  ppt_generator: { "zh-CN": "PPT 生成器", "en-US": "PPT Generator" },
  only_zh_skill: { "zh-CN": "仅中文技能" }, // 故意缺英文
};
export function resolveSkillI18n(skillKey: string, locale: "zh-CN" | "en-US"): { title: string } {
  const entry = SKILL_I18N[skillKey];
  if (!entry) return { title: skillKey };
  const value = locale === "en-US" ? entry["en-US"] ?? entry["zh-CN"] : entry["zh-CN"];
  return { title: value };
}
