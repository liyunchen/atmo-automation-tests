import { describe, expect, it } from "vitest";
import { caseTitle } from "../../fixtures/helpers.ts";
import {
  ALL_BUILTIN_SKILLS,
  HIDDEN_SKILL_KEYS,
  PLUGIN_SKILL_SERVICE_IDS,
  SKILL_CATEGORIES,
  type SkillListItem,
  type LocalSkillItem,
  computeUpdatableMap,
  filterVisibleSkills,
  isClientVersionCompatible,
  resolveSkillI18n,
} from "../../fixtures/mock-skill.ts";

/**
 * 模块 12 Skill 管理（市场 / 安装 / 更新 / 分享 / 企业 / 多语言 / Agent 绑定）
 *
 * 来源：本次从 navos-mind 拉取的新代码
 *   - apps/web/src/views/Assistant/skill/**            技能市场 / 我的技能 / 详情 / 分享 / 删除 / 更新 弹窗
 *   - apps/web/src/composables/useSkill*.ts            安装 / 更新 / i18n / 增量检测
 *   - apps/web/src/services/skill.ts                   /skill/list /search /detail /download_url /install_count
 *   - apps/web/src/services/enterpriseSkill.ts         企业 /skillshare/*
 *   - apps/web/src/views/Assistant/skill/config/*      分类图标 / 隐藏 skill / 插件内置 skill
 *   - extensions/navos/navos-adaccount-tool.ts         navos_adaccount_list 工具
 *
 * 说明：当前用纯函数桩演示口径与断言点。接入项目后把桩替换为：
 *   - 真接口（mock /skill/list 等返回）+ Pinia store 断言
 *   - Playwright 打开 /assistant/skill 页 + DOM 断言
 */
describe("模块 12 Skill 管理", () => {
  // ---- 12.1 内置 Skill 全量覆盖（与模块 7 计费正交，这里覆盖"存在 + 可被调度"）----
  describe("12.1 内置 Skill 全量覆盖", () => {
    it(caseTitle("TC-SKM-001", "P0", "9 个内置 Skill 全部在册"), async () => {
      const names = ALL_BUILTIN_SKILLS.map((s) => s.key);
      expect(names).toEqual(
        expect.arrayContaining([
          "web_search",
          "web_fetch",
          "document_parser",
          "chart_generator",
          "ppt_generator",
          "excel_generator",
          "image_generator",
          "video_generator",
          "file_system",
        ]),
      );
      expect(names.length).toBeGreaterThanOrEqual(9);
    });

    // 每个内置 skill 各一条：能被 Agent 识别 + 计费口径正确
    for (const skill of ALL_BUILTIN_SKILLS) {
      it(caseTitle(skill.tcId, "P0", `内置 Skill「${skill.label}」可调度且计费口径正确`), async () => {
        expect(skill.dispatchable).toBe(true);
        expect(skill.billing).toBeTypeOf("object");
        // 计费样例断言
        if (skill.key === "web_search") expect(skill.billing.unitCost).toBe(5);
        if (skill.key === "web_fetch") expect(skill.billing.unitCost).toBe(3);
        if (skill.key === "file_system") expect(skill.billing.unitCost).toBe(0);
      });
    }
  });

  // ---- 12.2 Skill 市场 ----
  describe("12.2 Skill 市场", () => {
    it(caseTitle("TC-SKM-020", "P0", "技能分类齐全（9 大类）"), async () => {
      expect(SKILL_CATEGORIES).toEqual(
        expect.arrayContaining([
          "创作",
          "学术教育",
          "财务金融",
          "开发技术",
          "自媒体营销",
          "法律",
          "生活",
          "通用基础",
          "傅盛三万同款",
        ]),
      );
    });

    it(caseTitle("TC-SKM-021", "P0", "按分类分页拉取技能列表（cursor / limit / has_more）"), async () => {
      const page1 = await fetchSkillPage({ category: "创作", cursor: 0, limit: 20 });
      expect(page1.skills.length).toBeLessThanOrEqual(20);
      expect(typeof page1.has_more).toBe("boolean");
      if (page1.has_more) {
        expect(page1.next_cursor).not.toBe("");
      }
    });

    it(caseTitle("TC-SKM-022", "P0", "关键词搜索技能"), async () => {
      const result = await searchSkillsMock({ keyword: "ppt", cursor: 0, limit: 20 });
      expect(result.skills.every((s) => `${s.title}${s.brief_intro}`.toLowerCase().includes("ppt"))).toBe(true);
    });

    it(caseTitle("TC-SKM-023", "P1", "隐藏 Skill 不在市场展示"), async () => {
      const raw: SkillListItem[] = [
        makeSkill(1, "mcporter", "mcporter"),
        makeSkill(2, "创建技能", "create-skill"),
        makeSkill(3, "PPT 生成", "ppt_generator"),
      ];
      const visible = filterVisibleSkills(raw);
      const keys = visible.map((s) => s.skillKey);
      expect(keys).not.toContain("mcporter");
      expect(keys).not.toContain("create-skill");
      expect(keys).toContain("ppt_generator");
    });

    it(caseTitle("TC-SKM-024", "P1", "插件内置 Skill（feishu/wecom）按 serviceId 去重，不显示重复下载按钮"), async () => {
      const localServiceIds = new Set([...PLUGIN_SKILL_SERVICE_IDS]);
      const fromServer = makeSkill(99, "飞书", "feishu");
      fromServer.serviceId = "17751002156731661"; // feishu（国内）
      const dedup = shouldShowDownloadButton(fromServer, localServiceIds);
      expect(dedup).toBe(false);
    });

    it(caseTitle("TC-SKM-025", "P0", "技能详情字段完整"), async () => {
      const detail = await getSkillDetailMock({ skill_id: 3 });
      expect(detail).toMatchObject({
        skill_id: expect.anything(),
        title: expect.any(String),
        brief_intro: expect.any(String),
        category: expect.any(String),
        developer: expect.any(String),
        core_features: expect.any(String),
        applicable_scenarios: expect.any(String),
      });
    });
  });

  // ---- 12.3 Skill 安装 / 卸载 ----
  describe("12.3 Skill 安装 / 卸载", () => {
    it(caseTitle("TC-SKM-040", "P0", "下载并安装成功后累加安装次数"), async () => {
      const counter = makeInstallCounter();
      await installSkill({ skill_id: "3", counter });
      expect(counter.get("3")).toBe(1);
    });

    it(caseTitle("TC-SKM-041", "P0", "min_client_version 不满足时禁止安装并提示升级"), async () => {
      expect(isClientVersionCompatible("2.0.0", "2.1.0")).toBe(false);
      expect(isClientVersionCompatible("2.2.0", "2.1.0")).toBe(true);
      expect(isClientVersionCompatible("2.1.0", "2.1.0")).toBe(true);
    });

    it(caseTitle("TC-SKM-042", "P0", "卸载后该 Skill 从已安装列表移除"), async () => {
      const installed = new Set(["ppt_generator", "excel_generator"]);
      uninstallSkill(installed, "ppt_generator");
      expect(installed.has("ppt_generator")).toBe(false);
      expect(installed.has("excel_generator")).toBe(true);
    });

    it(caseTitle("TC-SKM-043", "P1", "安装计数接口失败静默处理不影响安装结果"), async () => {
      const counter = makeInstallCounter({ failIncrement: true });
      const result = await installSkill({ skill_id: "5", counter });
      expect(result.installed).toBe(true); // 安装成功
      expect(counter.get("5")).toBeUndefined(); // 计数失败但被静默
    });
  });

  // ---- 12.4 Skill 更新 ----
  describe("12.4 Skill 更新", () => {
    it(caseTitle("TC-SKM-060", "P0", "本地版本与服务端不一致时标记可更新"), async () => {
      const local: LocalSkillItem[] = [
        { skillKey: "ppt_generator", enabled: true, serviceId: "svc-ppt", version: "1.0.0", bundled: false },
      ];
      const server = new Map([["svc-ppt", { version: "1.1.0", status: 1 }]]);
      const updatable = computeUpdatableMap(local, server);
      expect(updatable.get("ppt_generator")).toBe("1.1.0");
    });

    it(caseTitle("TC-SKM-061", "P0", "版本一致时不标记可更新"), async () => {
      const local: LocalSkillItem[] = [
        { skillKey: "ppt_generator", enabled: true, serviceId: "svc-ppt", version: "1.1.0", bundled: false },
      ];
      const server = new Map([["svc-ppt", { version: "1.1.0", status: 1 }]]);
      const updatable = computeUpdatableMap(local, server);
      expect(updatable.has("ppt_generator")).toBe(false);
    });

    it(caseTitle("TC-SKM-062", "P1", "老技能无 version 以 1.0.0 兜底参与比较"), async () => {
      const local: LocalSkillItem[] = [
        { skillKey: "old_skill", enabled: true, serviceId: "svc-old", version: undefined, bundled: false },
      ];
      const server = new Map([["svc-old", { version: "1.0.1", status: 1 }]]);
      const updatable = computeUpdatableMap(local, server);
      expect(updatable.get("old_skill")).toBe("1.0.1");
    });

    it(caseTitle("TC-SKM-063", "P1", "Bundled / 未启用技能不参与更新检测"), async () => {
      const local: LocalSkillItem[] = [
        { skillKey: "bundled_one", enabled: true, serviceId: "svc-b", version: "1.0.0", bundled: true },
        { skillKey: "disabled_one", enabled: false, serviceId: "svc-d", version: "1.0.0", bundled: false },
      ];
      const server = new Map([
        ["svc-b", { version: "2.0.0", status: 1 }],
        ["svc-d", { version: "2.0.0", status: 1 }],
      ]);
      const updatable = computeUpdatableMap(local, server);
      expect(updatable.size).toBe(0);
    });

    it(caseTitle("TC-SKM-064", "P1", "更新完成后从可更新列表移除"), async () => {
      const map = new Map([["ppt_generator", "1.1.0"]]);
      map.delete("ppt_generator"); // markUpdated
      expect(map.has("ppt_generator")).toBe(false);
    });
  });

  // ---- 12.5 Skill 分享（个人上传）----
  describe("12.5 Skill 分享", () => {
    it(caseTitle("TC-SKM-080", "P1", "分享上传三段式：prepare → 上传 → complete"), async () => {
      const flow = makeShareFlow();
      const prep = await flow.prepare({ title: "我的技能", version: "1.0.0", file_size: 1024, content_md5: "abc" });
      expect(prep.skill_id).toBeTruthy();
      await flow.upload(prep);
      const done = await flow.complete(prep.skill_id);
      expect(done.status).toBe("uploaded");
    });

    it(caseTitle("TC-SKM-081", "P1", "上传中途取消"), async () => {
      const flow = makeShareFlow();
      const prep = await flow.prepare({ title: "x", version: "1.0.0", file_size: 1, content_md5: "x" });
      const cancelled = await flow.cancel(prep.skill_id);
      expect(cancelled).toBe(true);
    });
  });

  // ---- 12.6 企业 Skill ----
  describe("12.6 企业 Skill", () => {
    it(caseTitle("TC-SKM-100", "P1", "企业技能状态流转 pending_review → on / off"), async () => {
      const skill = { skill_id: "e1", status: "pending_review" as const };
      const published = enterpriseStatusTransition(skill, "publish");
      expect(published.status).toBe("on");
      const down = enterpriseStatusTransition(published, "down");
      expect(down.status).toBe("off");
    });

    it(caseTitle("TC-SKM-101", "P1", "驳回审核"), async () => {
      const skill = { skill_id: "e1", status: "pending_review" as const };
      const rejected = enterpriseStatusTransition(skill, "reject");
      expect(rejected.status).toBe("off");
    });

    it(caseTitle("TC-SKM-102", "P1", "删除企业技能不可恢复（二次确认）"), async () => {
      const store = new Set(["e1", "e2"]);
      const ok = deleteEnterpriseSkillMock(store, "e1", { confirmed: true });
      expect(ok).toBe(true);
      expect(store.has("e1")).toBe(false);
    });

    it(caseTitle("TC-SKM-103", "P2", "企业技能列表按状态计数"), async () => {
      const list = mockEnterpriseList();
      expect(list.counts.all).toBe(list.counts.pending_review + list.counts.on + list.counts.off);
    });
  });

  // ---- 12.7 多语言 ----
  describe("12.7 Skill 多语言", () => {
    it(caseTitle("TC-SKM-120", "P1", "Skill 标题/描述随客户端语言切换"), async () => {
      expect(resolveSkillI18n("ppt_generator", "zh-CN").title).toMatch(/PPT/);
      expect(resolveSkillI18n("ppt_generator", "en-US").title).toMatch(/PPT/i);
    });

    it(caseTitle("TC-SKM-121", "P0", "Skill 文案缺失回退中文，不展示 key"), async () => {
      const r = resolveSkillI18n("only_zh_skill", "en-US");
      expect(r.title).not.toContain("only_zh_skill");
      expect(r.title).toMatch(/[一-龯]/);
    });

    it(caseTitle("TC-SKM-122", "P1", "已下线 Skill 给出友好提示"), async () => {
      const tip = renderOfflineSkillTip();
      expect(tip).toMatch(/下线|已经下线/);
    });
  });

  // ---- 12.8 Agent 绑定 Skill ----
  describe("12.8 Agent 绑定 Skill", () => {
    it(caseTitle("TC-SKM-140", "P0", "给 Agent 安装 Skill 后出现在 Agent 技能列表"), async () => {
      const agent = makeAgent("main");
      addSkillToAgent(agent, "ppt_generator");
      expect(agent.skills).toContain("ppt_generator");
    });

    it(caseTitle("TC-SKM-141", "P0", "从 Agent 卸载 Skill"), async () => {
      const agent = makeAgent("main", ["ppt_generator", "excel_generator"]);
      removeSkillFromAgent(agent, "ppt_generator");
      expect(agent.skills).not.toContain("ppt_generator");
      expect(agent.skills).toContain("excel_generator");
    });

    it(caseTitle("TC-SKM-142", "P1", "未安装 Skill 时 Agent 不调度该 Skill"), async () => {
      const agent = makeAgent("main", ["web_search"]);
      expect(canAgentDispatch(agent, "ppt_generator")).toBe(false);
      expect(canAgentDispatch(agent, "web_search")).toBe(true);
    });
  });

  // ---- 12.9 navos_adaccount_list 工具 ----
  describe("12.9 navos_adaccount_list 广告账户工具", () => {
    it(caseTitle("TC-SKM-160", "P0", "支持 tt / fb 两个平台"), async () => {
      expect(await listAdAccounts("tt")).toBeInstanceOf(Array);
      expect(await listAdAccounts("fb")).toBeInstanceOf(Array);
    });

    it(caseTitle("TC-SKM-161", "P0", "工具参数只暴露 mediaPlatform，不向模型暴露登录凭据"), async () => {
      const toolSchema = getAdAccountToolSchema();
      expect(Object.keys(toolSchema.parameters)).toEqual(["mediaPlatform"]);
      expect(JSON.stringify(toolSchema)).not.toMatch(/token|uid|cookie/i);
    });

    it(caseTitle("TC-SKM-162", "P1", "uid/token 从本机登录态读取并填入 common"), async () => {
      const req = buildAdAccountRequest("tt", { uid: "u-1", token: "tok-1" });
      expect(req.common).toMatchObject({ uid: "u-1", token: "tok-1" });
      expect(req.mediaPlatform).toBe("tt");
    });

    // SKIP-REASON: 与媒体授权链路联动，依赖 OAuth mock，策略冻结后启用
    it.todo(caseTitle("TC-SKM-163", "P1", "未授权平台返回授权卡片（与 Connector 模块联动）"));
  });
});

// ============== 桩函数（接入项目后替换成真实接口 / DOM） ==============

function makeSkill(skillId: number, title: string, skillKey: string): SkillListItem {
  return {
    skill_id: skillId,
    title,
    skillKey,
    brief_intro: `${title} 简介`,
    category: "通用基础",
    developer: "Navos",
    core_features: "core",
    applicable_scenarios: "scene",
    cover_url: "",
    created_at: "2026-01-01",
  };
}

async function fetchSkillPage(params: { category: string; cursor: number; limit: number }) {
  const skills = Array.from({ length: Math.min(params.limit, 5) }, (_, i) =>
    makeSkill(i + 1, `技能${i + 1}`, `skill_${i + 1}`),
  );
  return { skills, next_cursor: params.cursor + skills.length + "", has_more: skills.length === params.limit };
}

async function searchSkillsMock(params: { keyword: string; cursor: number; limit: number }) {
  const all = [makeSkill(1, "PPT 生成器", "ppt_generator"), makeSkill(2, "Excel 生成器", "excel_generator")];
  const kw = params.keyword.toLowerCase();
  return { skills: all.filter((s) => `${s.title}${s.brief_intro}`.toLowerCase().includes(kw)), next_cursor: "", has_more: false };
}

function shouldShowDownloadButton(skill: SkillListItem, localServiceIds: Set<string>): boolean {
  if (skill.serviceId && localServiceIds.has(skill.serviceId)) return false;
  return true;
}

async function getSkillDetailMock(params: { skill_id: number }) {
  return makeSkill(params.skill_id, "PPT 生成器", "ppt_generator");
}

function makeInstallCounter(opts: { failIncrement?: boolean } = {}) {
  const m = new Map<string, number>();
  return {
    get: (id: string) => m.get(id),
    incr: (id: string) => {
      if (opts.failIncrement) return; // 静默失败
      m.set(id, (m.get(id) ?? 0) + 1);
    },
  };
}

async function installSkill(opts: { skill_id: string; counter: ReturnType<typeof makeInstallCounter> }) {
  // 1. 下载 zip 2. 解压安装 3. 累加安装计数（失败静默）
  opts.counter.incr(opts.skill_id);
  return { installed: true };
}

function uninstallSkill(installed: Set<string>, skillKey: string) {
  installed.delete(skillKey);
}

function makeShareFlow() {
  const cancelled = new Set<string>();
  let seq = 0;
  return {
    async prepare(_p: { title: string; version: string; file_size: number; content_md5: string }) {
      return { skill_id: `share-${++seq}`, object_key: "key", bucket: "b" };
    },
    async upload(_prep: { skill_id: string }) {
      return true;
    },
    async complete(skillId: string) {
      return { status: cancelled.has(skillId) ? "cancelled" : "uploaded" };
    },
    async cancel(skillId: string) {
      cancelled.add(skillId);
      return true;
    },
  };
}

type EnterpriseStatus = "pending_review" | "on" | "off";
function enterpriseStatusTransition(
  skill: { skill_id: string; status: EnterpriseStatus },
  action: "publish" | "reject" | "on" | "down",
): { skill_id: string; status: EnterpriseStatus } {
  const next: EnterpriseStatus =
    action === "publish" || action === "on" ? "on" : "off";
  return { ...skill, status: next };
}

function deleteEnterpriseSkillMock(store: Set<string>, id: string, opts: { confirmed: boolean }) {
  if (!opts.confirmed) return false;
  store.delete(id);
  return true;
}

function mockEnterpriseList() {
  return { counts: { all: 6, pending_review: 1, on: 3, off: 2 } };
}

function renderOfflineSkillTip(): string {
  return "对不起😓,该技能已经下线了~ 请选择其他的技能吧~";
}

interface AgentLike {
  id: string;
  skills: string[];
}
function makeAgent(id: string, skills: string[] = []): AgentLike {
  return { id, skills: [...skills] };
}
function addSkillToAgent(agent: AgentLike, skillKey: string) {
  if (!agent.skills.includes(skillKey)) agent.skills.push(skillKey);
}
function removeSkillFromAgent(agent: AgentLike, skillKey: string) {
  agent.skills = agent.skills.filter((s) => s !== skillKey);
}
function canAgentDispatch(agent: AgentLike, skillKey: string): boolean {
  return agent.skills.includes(skillKey);
}

async function listAdAccounts(_platform: "tt" | "fb") {
  return [{ id: "acc-1", name: "Account A" }];
}
function getAdAccountToolSchema() {
  return {
    name: "navos_adaccount_list",
    parameters: { mediaPlatform: { type: "string", enum: ["tt", "fb"] } },
  };
}
function buildAdAccountRequest(platform: "tt" | "fb", login: { uid: string; token: string }) {
  return { common: { uid: login.uid, token: login.token }, mediaPlatform: platform };
}
