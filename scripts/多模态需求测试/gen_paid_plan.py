#!/usr/bin/env python3
"""按「每个模型每个参数值至少覆盖一次、贵模型低配、便宜模型高配」生成扣费用例计划（价格取自 mcd-estimates.json 实测估价）。"""
import json, os, itertools
ROOT=os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
RES = os.path.join(ROOT, "结果", "多模态需求测试", "海外版")  # 文档生成只针对海外版
est=json.load(open(f'{RES}/mcd-estimates.json',encoding='utf-8'))['video']
cat=json.load(open(f'{ROOT}/fixtures/live-catalog/video-global.json',encoding='utf-8'))
icat=json.load(open(f'{ROOT}/fixtures/live-catalog/image-global.json',encoding='utf-8'))
CAP={k:int(v*1.3) for k,v in {'Seedance 2.0 Mini':450,'Wan 3.0':450,'Seedance 2.0 Fast':450,'MiniMax H3 Max':360,'MiniMax H3':330,'Seedance 2.0':420,'Seedance 2.5':520}.items()}
EXC={'MiniMax H3':{'2k':680},'Seedance 2.0':{},'Seedance 2.5':{}}  # 分辨率覆盖例外上限
def price(d,res,dur,aud):
    for x in d['grid']:
        if x['resolution']==res and x['duration']==dur and (x['audio']==aud or x['audio'] is None):
            return x['points'] if x['points'] is not None else x['dom']
def ratio_delta(d,r):
    sw={x['value']:(x['points'] if x['points'] is not None else x['dom']) for x in d['sweeps']['画幅']}
    return (sw.get(r) or 0)-(sw.get('1:1') or 0) if sw.get(r) else 0
MATS={'Seedance 2.0':['无','1图','1段2秒视频','1段2秒音频','图+视频+音频','首尾帧(首+尾)','仅首帧'],
      'Seedance 2.5':['无','1图','1段2秒视频','图+视频','首尾帧(首+尾)','仅首帧','无'],
      'Seedance 2.0 Fast':['无','1图','1段2秒视频','1段2秒音频','图+视频+音频','首尾帧(首+尾)','仅首帧'],
      'Seedance 2.0 Mini':['无','1图','1段2秒视频','1段2秒音频','图+视频+音频','首尾帧(首+尾)','仅首帧'],
      'Wan 3.0':['无','1图','1段2秒视频','1段2秒音频','图+视频+音频','首尾帧(首+尾)'],
      'MiniMax H3':['无','1图','仅尾帧','首尾帧(首+尾)','2图','无','1图'],
      'MiniMax H3 Max':['无','1图','仅尾帧','首尾帧(首+尾)','2图','无','1图']}
plan=[]; total=0
for m in cat['models']:
    n=m['name']
    if n not in est: continue
    d=est[n]; P=m['nodes'][0]['parameters']
    R=P['ratio']['allowed']; S=P['resolution']['allowed']; D=P['duration']['allowed']
    A=['开启','关闭'] if 'generate_audio' in P else [None]
    W=['开启','关闭'] if 'watermark' in P else [None]
    cap=CAP[n]; subs=[]
    # 候选 (res,dur) 按价格 ≤ cap（含例外），时长从短到长循环以覆盖不同时长
    cand=[(s,du) for s in S for du in D if (price(d,s,du,A[0]) or 10**9)<=max(cap,EXC.get(n,{}).get(s,0))]
    cand.sort(key=lambda x:(x[1],S.index(x[0])))
    N=max(len(R),len(S))
    for i in range(N):
        r=R[i%len(R)]
        # 保证每个分辨率至少出现一次：优先取未覆盖分辨率里最短时长
        used=[x['res'] for x in subs]
        need=[s for s in S if s not in used and any(c[0]==s for c in cand)]
        pool=[c for c in cand if (c[0]==need[0])] if need else cand
        # 时长循环：在池里按已用时长挑最少用的
        du_used=[x['dur'] for x in subs]
        pool.sort(key=lambda c:(du_used.count(c[1]),c[1]))
        res,dur=pool[0]
        a=A[i%len(A)]; w=W[(i//len(A)+i)%len(W)] if W[0] else None
        pr=price(d,res,dur,a)+ratio_delta(d,r)
        subs.append({'ratio':r,'res':res,'dur':dur,'audio':a,'wm':w,'mat':MATS[n][i%len(MATS[n])],'price':pr})
    unc=[s_ for s_ in S if not any(x['res']==s_ for x in subs)]
    plan.append((n,subs,unc)); total+=sum(x['price'] for x in subs)
# 图片
img=[]
for m in icat['models']:
    P=m['nodes'][0]['parameters']; n=m['name']
    sizes=P['size']['allowed']; fmts=P['output_format']['allowed']
    qs=P.get('quality',{}).get('allowed',[None]); bgs=P.get('background',{}).get('allowed',[None])
    N=max(len(sizes),len(qs),len(bgs))
    rate=50 if n in('GPT Image 2','GPT Image 2.5 Flare','GPT Image 2.5 Sunburst') else None
    subs=[]
    for i in range(N):
        cnt=2 if (i==1 and 'n' in P) else 1
        subs.append({'size':sizes[i%len(sizes)],'fmt':fmts[i%len(fmts)],'n':cnt if 'n' in P else None,'q':qs[i%len(qs)],'bg':bgs[i%len(bgs)],'mat':['无','1图','无','2图','无'][i%5],'price':(rate*cnt if rate else None)})
    img.append((n,subs))
vt=sum(x['price'] for _,s,_u in plan for x in s)
it=sum(x['price'] or 0 for _,s in img for x in s)
out=[]
w=out.append
w('# 扣费测试计划（海外版）：每个模型、每个参数值至少覆盖一次')
w('')
w('> 价格来自实测估价（`mcd-estimates.json`）；贵模型用低分辨率短时长，便宜模型放宽。每个参数值至少出现一次：画幅全部取值、分辨率全部取值（受价格上限约束的除外）、音频开/关、水印开/关、各种素材组合。时长取多个值而不是穷举。')
w('')
w(f'**合计约 {vt+it} 积分（视频 {vt}，图片 {it}，图片中 SE 与 Nano Banana 2 单价未知未计入）**；当前余额 118,528。')
w('')
for n,s,unc in plan:
    w(f'## {n}（{len(s)} 次，约 {sum(x["price"] for x in s)} 积分）')
    w('')
    if unc: w(f'未覆盖的分辨率：{"、".join(unc)}（单次价格超过该模型的低配上限，仅用估价验证）。')
    if unc: w('')
    w('| # | 画幅 | 分辨率 | 时长 | 音频 | 水印 | 素材 | 预计积分 |')
    w('|---|---|---|---|---|---|---|---|')
    for i,x in enumerate(s,1):
        w(f'| {i} | {x["ratio"]} | {x["res"]} | {x["dur"]}秒 | {x["audio"] or "—"} | {x["wm"] or "—"} | {x["mat"]} | {x["price"]} |')
    w('')
for n,s in img:
    tot=sum(x['price'] or 0 for x in s)
    w(f'## {n}（{len(s)} 次，{"约 "+str(tot)+" 积分" if tot else "单价未知，先提交 1 次读余额"}）')
    w('')
    w('| # | 尺寸 | 格式 | 张数 | 质量 | 背景 | 素材 | 预计积分 |')
    w('|---|---|---|---|---|---|---|---|')
    for i,x in enumerate(s,1):
        w(f'| {i} | {x["size"]} | {x["fmt"]} | {x["n"] or "—"} | {x["q"] or "—"} | {x["bg"] or "—"} | {x["mat"]} | {x["price"] if x["price"] else "未知"} |')
    w('')
open(f'{ROOT}/../需求测试/扣费测试计划_海外版.md','w',encoding='utf-8').write('\n'.join(out))
items=[]
ab={'Seedance 2.0':'SD20','Seedance 2.5':'SD25','Seedance 2.0 Fast':'SD20F','Seedance 2.0 Mini':'SD20M','Wan 3.0':'WAN30','MiniMax H3':'MMH3','MiniMax H3 Max':'MMH3MAX','GPT Image 2':'GPT2','GPT Image 2 SE':'GPT2SE','GPT Image 2.5 Flare':'GPT25F','GPT Image 2.5 Sunburst':'GPT25S','Nano Banana 2':'NB2'}
for n,s_,u_ in plan:
    for i,x in enumerate(s_,1): items.append({'id':f'V-{ab[n]}-{i}','kind':'video','model':n,'ratio':x['ratio'],'res':x['res'],'dur':x['dur'],'audio':x['audio'],'wm':x['wm'],'mat':x['mat'],'price':x['price']})
for n,s_ in img:
    for i,x in enumerate(s_,1): items.append({'id':f'I-{ab[n]}-{i}','kind':'image','model':n,'size':x['size'],'fmt':x['fmt'],'n':x['n'],'q':x['q'],'bg':x['bg'],'mat':x['mat'],'price':x['price']})
mini=est['Seedance 2.0 Mini']
mp=price(mini,'480p',4,'开启')
items.append({'id':'X-REFUND-1','kind':'video','model':'Seedance 2.0 Mini','ratio':'1:1','res':'480p','dur':4,'audio':'开启','wm':None,'mat':'失败退款图','price':mp,'note':'失败退款：使用会被审核拒绝的图，验证任务失败后预扣全额退回'})
items.append({'id':'X-IDEM-1','kind':'video','model':'Seedance 2.0 Mini','ratio':'1:1','res':'480p','dur':4,'audio':'开启','wm':None,'mat':'无','price':mp,'double':True,'note':'幂等：发送时连点两次，应只建 1 个任务、只扣 1 次（最坏 2 倍）'})
out.append('## 专项用例（Seedance 2.0 Mini，480p、4 秒）')
out.append('')
out.append('| 编号 | 用例 | 预计积分 |')
out.append('|---|---|---|')
out.append(f'| X-REFUND-1 | 失败退款：使用 `失败退款的图片.png`，任务失败后预扣应全额退回 | {mp} |')
out.append(f'| X-IDEM-1 | 幂等：发送时连点两次，应只建 1 个任务、只扣 1 次 | {mp}（最坏 {2*mp}） |')
open(f'{ROOT}/../需求测试/扣费测试计划_海外版.md','w',encoding='utf-8').write('\n'.join(out))
json.dump(items,open(f'{RES}/paid-plan.json','w',encoding='utf-8'),ensure_ascii=False,indent=1)
print('视频',vt,'图片',it,'次数',sum(len(s) for _,s,_u in plan),sum(len(s) for _,s in img))
for n,s,u in plan: print(n,len(s),sum(x['price'] for x in s),'未覆盖',u)
