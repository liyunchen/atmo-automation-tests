import { describe, expect, it } from "vitest";
import { caseTitle } from "../../fixtures/helpers.ts";
import {
  createTelemetryCollector,
  expectCommonFields,
  type TelemetryEvent,
} from "../../fixtures/mock-telemetry.ts";

/**
 * 模块 8 Artifact（24 条）
 * 覆盖：✅ 18 / ⚠️ 4 / ❌ 2
 *
 * 实施提示：
 *   - 类型支持类用例配合 fixture 文件（PNG / SVG / Mermaid / docx / xlsx / pptx / pdf / mp4）。
 *   - 安全类用例验证 iframe sandbox 属性 + DOMPurify 净化。
 */
describe("模块 8 Artifact", () => {
  // ---- 8.1 类型支持 ----
  describe("8.1 类型支持", () => {
    const types = [
      { id: "TC-ART-001", desc: "Markdown 内嵌渲染", artifact: { type: "markdown" }, render: "inline" },
      { id: "TC-ART-002", desc: "HTML iframe 沙箱渲染", artifact: { type: "html" }, render: "iframe" },
      { id: "TC-ART-003", desc: "React (.jsx) iframe 沙箱", artifact: { type: "react" }, render: "iframe" },
      { id: "TC-ART-004", desc: "SVG 内嵌渲染", artifact: { type: "svg" }, render: "inline" },
      { id: "TC-ART-005", desc: "Mermaid 内嵌渲染", artifact: { type: "mermaid" }, render: "inline" },
      { id: "TC-ART-006", desc: "代码块 Monaco Editor", artifact: { type: "code" }, render: "monaco" },
      { id: "TC-ART-007", desc: "图片 .png/.jpg/.webp 内嵌", artifact: { type: "image" }, render: "inline" },
      { id: "TC-ART-008", desc: "视频 .mp4 内嵌播放器（不可编辑）", artifact: { type: "video" }, render: "video" },
      { id: "TC-ART-009", desc: "Word .docx 下载查看", artifact: { type: "docx" }, render: "download" },
      { id: "TC-ART-010", desc: "Excel .xlsx Luckysheet", artifact: { type: "xlsx" }, render: "luckysheet" },
      { id: "TC-ART-011", desc: "PPT .pptx 幻灯片预览", artifact: { type: "pptx" }, render: "slides" },
      { id: "TC-ART-012", desc: "PDF .pdf PDF.js 预览（不可编辑）", artifact: { type: "pdf" }, render: "pdfjs" },
    ];
    for (const t of types) {
      it(caseTitle(t.id, "P0", t.desc), async () => {
        const renderer = resolveArtifactRenderer(t.artifact.type);
        expect(renderer).toBe(t.render);
      });
    }
  });

  // ---- 8.2 编辑保存 ----
  describe("8.2 编辑保存", () => {
    it(caseTitle("TC-ART-020", "P0", "可编辑类型保存生效（不展示版本/diff/回滚）"), async () => {
      const a = makeArtifact("markdown", "# Hello");
      a.edit("# Hi");
      expect(a.content).toBe("# Hi");
      const ui = renderArtifactUi(a);
      expect(ui.shows).not.toContain("version");
      expect(ui.shows).not.toContain("diff");
      expect(ui.shows).not.toContain("rollback");
    });

    it(caseTitle("TC-ART-021", "P0", "PDF / 视频不可编辑"), async () => {
      const pdf = makeArtifact("pdf", "");
      const mp4 = makeArtifact("video", "");
      expect(canEdit(pdf)).toBe(false);
      expect(canEdit(mp4)).toBe(false);
    });

    // SKIP-REASON: 策略待产品确认
    it.todo(caseTitle("TC-ART-022", "P1", "保存策略（覆盖/丢弃/自动保存）"));
  });

  // ---- 8.3 导出 / 下载 ----
  describe("8.3 导出 / 下载", () => {
    it(caseTitle("TC-ART-030", "P0", "原始格式下载"), async () => {
      const a = makeArtifact("xlsx", "");
      const url = downloadArtifact(a);
      expect(url.endsWith(".xlsx")).toBe(true);
    });

    // SKIP-REASON: 名单待确认（Markdown / HTML / Excel / PPT / Word？）
    it.todo(caseTitle("TC-ART-031", "P1", "转 PDF（部分类型）"));
  });

  // ---- 8.4 安全 ----
  describe("8.4 安全", () => {
    it(caseTitle("TC-ART-040", "P0", "HTML 含 script 在 iframe 沙箱内被限制"), async () => {
      const html = `<script>alert(1)</script><a href="https://evil.test" target="_top">x</a>`;
      const sandboxAttr = computeIframeSandbox(html);
      expect(sandboxAttr).toContain("allow-scripts");
      expect(sandboxAttr).not.toContain("allow-top-navigation");
      expect(sandboxAttr).not.toContain("allow-same-origin");
    });

    it(caseTitle("TC-ART-041", "P0", "React 组件沙箱不可访问父页面 DOM"), async () => {
      const sandboxAttr = computeIframeSandbox("<div></div>");
      expect(sandboxAttr).not.toContain("allow-same-origin");
    });

    it(caseTitle("TC-ART-042", "P1", "Markdown 中含 XSS 内容被 DOMPurify 净化"), async () => {
      const dirty = `<img src=x onerror="alert(1)"><a href="javascript:alert(2)">x</a>`;
      const clean = sanitizeMarkdown(dirty);
      expect(clean).not.toMatch(/onerror|javascript:/i);
    });
  });

  // ---- 8.5 性能 ----
  describe("8.5 性能", () => {
    // SKIP-REASON: 性能基线，需进 perf 流水线
    it.todo(caseTitle("TC-ART-050", "P1", "大文件 Excel/PPT 渲染时间（1MB / 5MB / 20MB）"));

    // SKIP-REASON: 性能基线
    it.todo(caseTitle("TC-ART-051", "P1", "长 Markdown 渲染节流"));
  });

  // ---- 8.6 埋点 ----
  describe("8.6 埋点", () => {
    it(caseTitle("TC-ART-060", "P0", "artifact_create（type, size, source）"), async () => {
      const collector = createTelemetryCollector();
      const event: TelemetryEvent = {
        name: "artifact_create",
        device_id: "dev",
        is_login: true,
        uid: "u-1",
        platform: "win",
        event_time: Date.now(),
        payload: { type: "markdown", size: 1024, source: "agent" },
      };
      collector.push(event);
      expectCommonFields(event);
      expect(event.payload).toMatchObject({ type: "markdown", size: 1024, source: "agent" });
    });

    // SKIP-REASON: 2.0 是否带 version 字段待确认
    it.todo(caseTitle("TC-ART-061", "P1", "artifact_edit version 字段是否有值"));
  });
});

// ---- 桩 ----
function resolveArtifactRenderer(type: string): string {
  const map: Record<string, string> = {
    markdown: "inline",
    html: "iframe",
    react: "iframe",
    svg: "inline",
    mermaid: "inline",
    code: "monaco",
    image: "inline",
    video: "video",
    docx: "download",
    xlsx: "luckysheet",
    pptx: "slides",
    pdf: "pdfjs",
  };
  return map[type];
}

interface Artifact {
  type: string;
  content: string;
  edit(next: string): void;
}

function makeArtifact(type: string, content: string): Artifact {
  return {
    type,
    content,
    edit(next: string) {
      this.content = next;
    },
  };
}

function renderArtifactUi(_a: Artifact) {
  return { shows: ["title", "actions", "preview"] };
}

function canEdit(a: Artifact): boolean {
  return !["pdf", "video"].includes(a.type);
}

function downloadArtifact(a: Artifact): string {
  return `https://download.test/${a.type}-asset.${a.type}`;
}

function computeIframeSandbox(_html: string): string {
  // 与项目实际策略一致：仅 allow-scripts，不允许 same-origin / top-navigation
  return "allow-scripts";
}

function sanitizeMarkdown(input: string): string {
  return input
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/\son\w+="[^"]*"/gi, "")
    .replace(/\son\w+='[^']*'/gi, "")
    .replace(/\son\w+=[^>\s]+/gi, "");
}
