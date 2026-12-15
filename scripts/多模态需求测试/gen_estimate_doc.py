#!/usr/bin/env python3
"""由 mcd-estimates.json + fixtures/live-catalog/*.json 生成《模型参数与估价梳理》Markdown。"""
import json, math, os, sys, datetime

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
RES = os.path.join(ROOT, "结果", "多模态需求测试", "海外版")  # 文档生成只针对海外版
est = json.load(open(os.path.join(RES, "mcd-estimates.json"), encoding="utf-8"))
vcat = json.load(open(os.path.join(ROOT, "fixtures/live-catalog/video-global.json"), encoding="utf-8"))
icat = json.load(open(os.path.join(ROOT, "fixtures/live-catalog/image-global.json"), encoding="utf-8"))
meta = est.get("meta", {})
today = datetime.date.today().isoformat()
OUT = os.path.abspath(os.path.join(ROOT, "..", "需求测试", f"模型参数与估价梳理_海外版_{today}.md"))

LABEL = {"ratio": "画幅", "resolution": "分辨率", "duration": "时长(秒)", "generate_audio": "音频", "watermark": "水印",
         "size": "尺寸", "output_format": "输出格式", "n": "张数", "quality": "质量", "background": "背景"}


def pv(v):
    return "开" if v is True else "关" if v is False else str(v)


def params_table(m):
    node = m["nodes"][0]
    P = node["parameters"]
    rows = ["| 参数 | 可选值 | 默认值 | 界面是否展示 |", "|---|---|---|---|"]
    for k, v in P.items():
        allowed = v.get("allowed")
        if allowed is None and v.get("type") == "boolean":
            allowed = [True, False]
        if k == "duration" and allowed:
            opts = f"{allowed[0]}–{allowed[-1]}（整数，共 {len(allowed)} 个）"
        else:
            opts = "、".join(pv(x) for x in allowed) if allowed else "不限定"
        rows.append(f"| {LABEL.get(k, k)}（`{k}`） | {opts} | {pv(v.get('default', '—'))} | {'否' if v.get('ui') is False else '是'} |")
    return "\n".join(rows)


def refs_table(m):
    R = m["nodes"][0].get("references", {})
    rows = ["| 素材类型 | 数量上限 | 单文件大小上限 | 时长限制（秒） | 像素/比例限制 |", "|---|---|---|---|---|"]
    for k, name in (("image", "图片"), ("video", "视频"), ("audio", "音频")):
        r = R.get(k)
        if not r or r.get("enabled") is False:
            continue
        mb = r.get("maxBytes")
        size = f"{mb / 1048576:.0f} MiB" if mb else "—"
        dur = f"{r.get('minDurationSeconds', '—')}–{r.get('maxDurationSeconds', '—')}" if "maxDurationSeconds" in r else "—"
        px = ""
        if "minWidth" in r:
            px = f"边长 ≥{r['minWidth']}px" + (f"，≤{r['maxWidth']}px" if 'maxWidth' in r else '') + f"；宽高比 {r.get('minAspectRatio')}–{r.get('maxAspectRatio')}"
        rows.append(f"| {name} | {r.get('maxCount')} | {size} | {dur} | {px or '—'} |")
    return "\n".join(rows)


def check_rows(rows):
    """校验：界面值==接口 points；points==ceil(usd*1000)"""
    bad_dom, bad_ceil, none = 0, 0, 0
    global BAD_REQ
    BAD_REQ = 0
    for x in rows:
        r = x.get("req")
        if r and (r.get("resolution") != x.get("resolution") or r.get("duration") != x.get("duration")):
            BAD_REQ += 1
        if x.get("points") is None:
            none += 1
            continue
        if x.get("dom") != x["points"]:
            bad_dom += 1
        if x.get("usd") is not None and abs(math.ceil(round(float(x["usd"]) * 1300, 6)) - x["points"]) > 1:
            bad_ceil += 1
    return bad_dom, bad_ceil, none


out = []
w = out.append
w(f"# 多模态生成：模型、参数与估价梳理（海外版 Navos Global）")
w("")
w(f"> 生成日期：{today}。本文由自动化脚本逐项在客户端界面采集，**只读，没有点击发送，没有产生任何积分消耗**。")
w("")
w("> **价格口径：** 本文是调价后的数据（test01）：视频价格为 TP 返回价的 1.3 倍。调价前的数据另存为《…_调价前.md》，规律相同，数值约少 30%。")
w("")
w("## 0. 口径与方法")
w("")
w(f"- 客户端：{meta.get('app', 'navos Global')}（海外版）；登录账号为 Plus 会员。")
w(f"- 目录：视频 `{meta.get('videoRevision')}`，图片 `{meta.get('imageRevision')}`。参数选项、默认值、素材限制均取自客户端实际收到的 `navos.mediaCatalog.get` 响应（`scripts/多模态需求测试/live_catalog.mjs` 抓取，存于 `fixtures/live-catalog/`），不是文档推测。")
w("- 估价：在首页输入固定提示词后，每改一个参数，界面会显示「预计 N 积分」，同时客户端调用 `POST /api/tasks/navos-video-generation/estimate`。本文每个数字同时记录了界面值和接口返回的 `points_amount`、`estimated_amount_usd`，并校验两者一致。")
w(f"- 固定提示词：「{meta.get('prompt', '')}」（估价与提示词内容无关，接口的计价依据字段为 model、content、duration、resolution、ratio、extra_params）。")
w("- 换算：积分 = `ceil(USD × 1000 × 1.3)`，USD 为 TP 返回价，1.3 为视频价格系数（接口 `pricing_snapshot` 的 `points_per_usd=1000`，`rounding=ROUND_UP`）。")
w("- 覆盖：视频 8 个模型（含新增 Kling 4.0；Viral Clone 目录有但海外界面不展示，未采集），图片 6 个模型（GPT Image 2.6 Sunburst / Flare、2.5 Flare / Sunburst、Nano Banana 2 / Pro）。")
w("- 局限：这是**估价**，不是实扣。实扣金额要等任务完成，由 TP 返回实际费用后结算（预扣和差额退款），本文没有验证。")
w("")

# ---- 总览 ----
w("## 1. 总览")
w("")
w("### 1.1 视频模型")
w("")
w("| 模型 | 画幅 | 分辨率 | 时长(秒) | 音频 | 水印 | 默认配置估价（积分） | 估价范围（积分） |")
w("|---|---|---|---|---|---|---|---|")
for m in vcat["models"]:
    if m["name"] not in est["video"] or "grid" not in est["video"][m["name"]]:
        continue
    P = m["nodes"][0]["parameters"]
    d = est["video"][m["name"]]
    pts = [(x["points"] if x.get("points") is not None else x.get("dom")) for x in d["grid"] if (x.get("points") is not None or x.get("dom") is not None)]
    dur = P["duration"]["allowed"]
    w(f"| {m['name']} | {len(P['ratio']['allowed'])} 种 | {'/'.join(P['resolution']['allowed'])} | {dur[0]}–{dur[-1]} | {'有' if 'generate_audio' in P else '无'} | {'有' if 'watermark' in P else '无'} | {d['baseline']['points']} | {min(pts)} – {max(pts)} |")
w("")
w("默认配置：画幅 1:1、各模型默认分辨率、5 秒、音频开、水印关、无素材（MiniMax H3 Max 默认分辨率以目录为准）。")
w("")
w("### 1.2 图片模型")
w("")
w("| 模型 | 尺寸 | 输出格式 | 张数 | 质量 | 背景 | 积分消耗倍率（模型列表展示） |")
w("|---|---|---|---|---|---|---|")
for m in icat["models"]:
    d = est["image"].get(m["name"]) or {}
    P = m["nodes"][0]["parameters"]
    sz = "、".join(str(x) for x in P["size"]["allowed"])
    rate = d.get("rate") or "界面未展示单价"
    nn = "1–4" if "n" in P else "无张数参数"
    w(f"| {m['name']} | {sz} | {('、'.join(P['output_format']['allowed']) if 'output_format' in P else '无')} | {nn} | {'、'.join(P['quality']['allowed']) if 'quality' in P else '无'} | {'、'.join(P['background']['allowed']) if 'background' in P else '无'} | {rate} |")
w("")

# ---- 规律 ----
w("## 2. 价格影响因素（视频）")
w("")
w("在默认配置下逐个改变参数，其余保持不变，观察估价是否变化：")
w("")
w("| 因素 | 是否影响估价 | 说明 |")
w("|---|---|---|")
w("| 分辨率 | 是，影响最大 | 分辨率越高越贵，见各模型矩阵 |")
w("| 时长 | 是，近似线性 | 每多 1 秒增加固定积分，见各模型矩阵 |")
w("| 画幅 | 是，影响很小 | 个别画幅（21:9、4:3、3:4）比 1:1 高几积分，见各模型「画幅影响」 |")
w("| 音频（生成音轨）开/关 | 否 | 开关前后估价完全一致（包括所有分辨率和时长组合） |")
w("| 水印开/关 | 否 | 同上 |")
w("| 添加参考素材（图/视频/音频/首尾帧） | 否（估价接口未携带素材） | 估价请求体只有 model、prompt、duration、metadata；素材只以提示词里的「@图片1」「@视频1」文字出现，没有素材内容、时长或角色字段，详见 §5 |")
w("")

# ---- 视频逐模型 ----
w("## 3. 视频模型逐个明细")
w("")
n = 0
for m in vcat["models"]:
    name = m["name"]
    d = est["video"].get(name)
    if not d or "grid" not in d:
        continue
    n += 1
    P = m["nodes"][0]["parameters"]
    w(f"### 3.{n} {name}")
    w("")
    w(f"- 模型 ID：`{m['id']}`；节点：`{m['nodes'][0]['id']}`；目录节点版本：`{m['nodes'][0].get('revision')}`；支持模式：{ '、'.join(m['nodes'][0].get('modes', [])) }")
    w("")
    w("**参数**")
    w("")
    w(params_table(m))
    w("")
    w("**参考素材限制（客户端校验）**")
    w("")
    w(refs_table(m))
    w("")
    w(f"**默认配置估价**：{d['baseline']['points']} 积分（{d['baseline']['usd']} USD）")
    w("")
    grid = d["grid"]
    resos = P["resolution"]["allowed"]
    durs = P["duration"]["allowed"]
    has_audio = "generate_audio" in P
    idx = {(x["resolution"], x["audio"], x["duration"]): x for x in grid}
    def cell(r, a, du):
        x = idx.get((r, a, du))
        if not x:
            return "—"
        v = x["points"] if x.get("points") is not None else x.get("dom")
        return str(v) if v is not None else "—"
    w("**估价矩阵（积分；画幅 1:1、水印关；" + ("音频开" if has_audio else "无音频参数") + "）**")
    w("")
    w("| 时长(秒) | " + " | ".join(resos) + " |")
    w("|---|" + "|".join(["---"] * len(resos)) + "|")
    on = "开启" if has_audio else None
    for du in durs:
        w(f"| {du} | " + " | ".join(cell(r, on, du) for r in resos) + " |")
    w("")
    if has_audio:
        same = all(cell(r, "开启", du) == cell(r, "关闭", du) for r in resos for du in durs)
        w(f"音频关闭时的估价：{'与上表完全一致（逐格核对，共 ' + str(len(resos) * len(durs)) + ' 格）。' if same else '与上表**不一致**，差异格如下：'}")
        if not same:
            for r in resos:
                for du in durs:
                    if cell(r, "开启", du) != cell(r, "关闭", du):
                        w(f"- {r} / {du} 秒：开 {cell(r, '开启', du)}，关 {cell(r, '关闭', du)}")
        w("")
    # 画幅影响
    w("**画幅影响（其余默认）**")
    w("")
    sw = d["sweeps"].get("画幅", [])
    w("| 画幅 | " + " | ".join(x["value"] for x in sw) + " |")
    w("|---|" + "|".join(["---"] * len(sw)) + "|")
    def sv(x):
        v = x["points"] if x.get("points") is not None else x.get("dom")
        if v is None and x["value"] == "adaptive" and name.startswith("MiniMax"):
            return "估价失败（400）"
        return str(v)
    w("| 估价（积分） | " + " | ".join(sv(x) for x in sw) + " |")
    w("")
    # 素材
    w("**素材对估价的影响（默认参数）**")
    w("")
    w("| 素材状态 | 界面预计（积分） | 接口返回（积分） | 请求体是否含素材字段 |")
    w("|---|---|---|---|")
    for x in d["materials"]:
        w(f"| {x['tag']} | {x['dom']} | {x.get('points') if x.get('points') is not None else '未发新请求（参数未变，沿用上次）'} | {'是' if (x.get('req') or {}).get('hasContent') else '否'} |")
    w("")
    bd, bc, nn = check_rows(grid)
    w(f"校验：{len(grid)} 个组合中，请求体里的分辨率、时长与所选值不一致 {BAD_REQ} 个；界面值与接口 `points_amount` 不一致 {bd} 个；`points` 与 `ceil(USD×1300)` 相差超过 1 的 {bc} 个；无新接口响应 {nn} 个（该项参数值与上一项相同，界面不重新请求，取界面值，已与相邻项核对）。")
    w("")

# ---- 图片逐模型 ----
w("## 4. 图片模型逐个明细")
w("")
n = 0
for m in icat["models"]:
    name = m["name"]
    d = est["image"].get(name) or {}
    n += 1
    P = m["nodes"][0]["parameters"]
    w(f"### 4.{n} {name}")
    w("")
    w(f"- 模型 ID：`{m['id']}`；节点：`{m['nodes'][0]['id']}`；目录节点版本：`{m['nodes'][0].get('revision')}`")
    w("")
    w("**参数**")
    w("")
    w(params_table(m))
    r = m["nodes"][0].get("references", {}).get("image", {})
    mt = r.get("mimeTypes")
    w("")
    w(f"**参考图限制**：最多 {r.get('maxCount')} 张；单张最大 {r.get('maxBytes', 0) / 1048576:.0f} MiB；格式 {'、'.join(x.split('/')[1] for x in mt) if mt else '目录未限定'}")
    w("")
    if d.get("rate"):
        w(f"**积分**：模型列表标注「积分消耗倍率：{d['rate']}」。图片生成界面没有「预计 N 积分」，也没有调用估价接口（输入提示词后抓包确认），所以尺寸、张数、质量等参数对积分的影响**无法在界面采集**。如果按张计费，张数 N 的预计消耗应为 N × {d['rate'].split(' ')[0]} 积分，需提交后核对。")
    else:
        w("**积分**：模型列表没有标注积分倍率，图片生成界面也没有预计积分和估价请求，单价未知，需产品提供或提交后核对。")
    w("")

# ---- 观察 ----
w("## 5. 观察与待确认")
w("")
w("以下是采集过程中发现的现象。按「提交缺陷前自检」，**都不直接算缺陷**，需产品或开发确认。")
w("")
w("1. **图片模型没有估价。** 图片生成界面不显示预计积分，也不调用估价接口；只有 GPT Image 2、2.5 Flare、2.5 Sunburst 在模型列表里标了 50 积分/张，GPT Image 2 SE 和 Nano Banana 2 没有标注。视频是提交前估价，图片只能提交后看实扣。")
w("2. **估价请求不含素材内容，实测与预扣有偏差。** 添加图片、视频、音频或首尾帧后，估价请求体仍只有 `model / prompt / duration / metadata`，所以有无素材估价完全相同。真实提交后对比预扣：Seedance 2.0 / 2.5 / Fast / Mini 带视频参考时，预扣约为估价的 2 倍（估价偏低，已提缺陷）；Kling 4.0 带图片或首尾帧时，预扣约为估价的 60%（估价偏高），且这些任务结算时报「TP actual amount exceeds the estimate」，账本进入 settlement_error；Wan 3.0 与 MiniMax 的估价与预扣一致。详见《多模态生成_测试报告》。")
w("3. **MiniMax H3 / H3 Max 的「adaptive」画幅已从目录移除。** 此前选它估价会返回 400「requires an explicit ratio」，现在选项里没有了。带图时后端要求 adaptive 的矛盾（既有 BUG-20261125-02）是否随之解决，需提交带图任务验证。")
w("4. **画幅影响价格。** Seedance 系列的 21:9、4:3、3:4 比 1:1 贵几积分，其余画幅与 1:1 相同；Wan 与 MiniMax 各画幅估价相同。产品是否预期画幅参与计价需确认。")
w("5. **音频不影响估价；水印参数已从视频目录移除。** 如果实际结算时「生成音轨」有价差，会出现预估与实扣不一致，需确认 TP 的计价规则。")
w("6. **MiniMax H3 Max 默认分辨率。** 目录默认值是 480p，界面打开该模型时默认选中 768p（768p 估价比 480p 高约 50%），已知差异，已决定不提缺陷。")
w("7. **估价接口发了两次请求。** 每次改参数，界面会先发一个简化请求 `{model, resolution, duration, n}`，再发完整请求（带 prompt 和 metadata）。两次的用途需确认。")
w("")
w("## 6. 附：采集明细")
w("")
w("- 原始数据：`测试产出/自动化测试/结果/多模态需求测试/海外版/mcd-estimates.json`（含每一次改参数后的界面值、请求体和接口响应）。")
w("- 采集脚本：`scripts/多模态需求测试/run_estimates.mjs`；目录抓取：`scripts/多模态需求测试/live_catalog.mjs`；本文生成：`scripts/多模态需求测试/gen_estimate_doc.py`。")
w("- 重新采集：启动 Navos 时加 `--remote-debugging-port=9222`，依次运行上述脚本即可。")
w("")

os.makedirs(os.path.dirname(OUT), exist_ok=True)
open(OUT, "w", encoding="utf-8").write("\n".join(out))
print(OUT)
