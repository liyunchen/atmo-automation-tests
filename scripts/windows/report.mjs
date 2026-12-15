import fs from 'node:fs';
import path from 'node:path';
import {clean,reason} from './plans.mjs';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const time=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const states={passed:'通过',failed:'失败',skipped:'跳过',missed:'未执行',unknown:'待核实'};
export function compile(dir,plan,exit,issue=''){
 const read=name=>{try{return fs.readFileSync(path.join(dir,name),'utf8')}catch{return ''}};
 let data={};try{data=JSON.parse(read('结果.json'))}catch{}
 const events=read('进度.jsonl').split('\n').filter(Boolean).flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}});
 const suites=data.testResults||[];
 const all=suites.flatMap(s=>s.assertionResults||[]);
 const errors=suites.filter(s=>s.status==='failed'&&s.message).map(s=>reason(s.message));
 const unresolved=read('待核实提交.txt').trim();
 const rows=plan.ids.map(id=>{
   const item=all.find(a=>a.title.startsWith(id+' '));
   const entries=events.filter(e=>e.id===id);
   const has=kind=>entries.some(e=>e.kind===kind);
   const unknown=unresolved===id||(has('submit')&&!has('receipt'));
   const state=unknown?'unknown':has('skip')?'skipped':has('fail')||item?.status==='failed'&&has('start')?'failed':item?.status==='passed'&&has('pass')?'passed':'missed';
   const failure=reason(item?.failureMessages?.[0]);
   return {id,title:item?.title?.slice(id.length).trim()||entries.find(e=>e.kind==='start')?.text||'',duration:item?.duration,state,entries,failure};
 });
 const counts=Object.fromEntries(Object.keys(states).map(k=>[k,rows.filter(i=>i.state===k).length]));
 const notes=[issue,...new Set(errors),unresolved&&`${unresolved} 可能已经提交。请先核对任务和积分记录，不要直接重跑。`].filter(Boolean);
 if(!notes.length&&!counts.failed&&(!data.success||exit!==0)){
   const firstError=read('执行日志.txt').split('\n').find(line=>/BLOCKED|^Error:|^错误|^FAIL|预检失败/.test(line));
   notes.push(reason(firstError)||'测试进程未正常完成，请查看执行日志。');
 }
 const status=counts.unknown?'提交待核实':counts.failed?'存在失败':notes.length||counts.missed||!counts.passed?'未完整执行':counts.skipped?'部分跳过':'全部通过';
 return {rows,counts,notes,status,ok:status==='全部通过',exit};
}
export function report(dir,plan,region,exit,issue){
 const result=compile(dir,plan,exit,issue);
 const {counts,rows,status,notes,ok}=result;
 const head=rows.map(row=>{
  const shots=row.entries.filter(e=>e.kind==='shot'&&/^(?:D-20-|W-)\d{3}-\d+\.jpg$/.test(e.file));
  const steps=row.entries.filter(e=>!['start','pass','fail','shot'].includes(e.kind));
  const images=shots.map(e=>`<a href="${e.file}" target="_blank" rel="noopener"><img loading="lazy" src="${e.file}" alt="${esc(e.text)}"><small>${esc(e.text)} ↗</small></a>`).join('');
  return `<article data-status="${row.state}"><div><div class="meta"><b>${esc(row.id)}</b> <em>${states[row.state]}</em> ${row.duration==null?'':(row.duration/1000).toFixed(1)+' 秒'}</div><h3>${esc(row.title)}</h3>${steps.map(e=>`<small>${time(e.time)}　${esc(e.text)}</small>`).join('')}${row.failure?`<pre>${esc(row.failure)}</pre>`:''}</div><aside>${images}</aside></article>`;
 }).join('');
 const button=(k,s,n)=>`<button data-k="${k}">${s} <strong>${n}</strong></button>`;
 const html=`<!DOCTYPE html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Navos · ${plan.title} · ${status}</title><style>
 *{box-sizing:border-box}body{margin:0 auto;max-width:1120px;padding:32px 4%;font:15px/1.65 'Microsoft YaHei UI',sans-serif;color:#1c3149;background:#f5f7fb}header,article{background:white;border:1px solid #dee5ed;border-radius:14px;padding:20px 24px;margin-bottom:12px}label,b{font:600 13px/1.6 Consolas,monospace;letter-spacing:.5px;color:#4a6182}h1{font-size:25px;margin:6px 0}h3{font-size:16px;margin:8px 0}small{display:block;color:#516787}button,input{font:inherit;border:1px solid #cdd8e5;border-radius:8px;background:white;padding:8px 12px;margin:3px;color:inherit}button{cursor:pointer}button.on{color:white;background:#1f476c}nav{margin:16px 0}input{width:min(230px,94%)}a{color:#245eaf}article{display:grid;grid-template-columns:1fr auto;gap:10px}article[hidden]{display:none}article>div{min-width:0;overflow-wrap:anywhere}em{font:600 14px 'Microsoft YaHei UI';margin:0 10px;color:#5b6b81}article[data-status=passed] em{color:#08785d}article[data-status=failed] em,article[data-status=unknown] em{color:#af311e}pre{white-space:pre-wrap;overflow-wrap:anywhere;color:#943415;font:14px/1.65 'Microsoft YaHei UI';padding:12px;border-radius:6px;background:#fff2eb}img{width:168px;max-width:32vw;border-radius:6px;border:1px solid #dde4ec}aside a{display:block;text-decoration:none;margin-bottom:6px}footer{color:#536a86}</style>
 <header><label>NAVOS　 /　 ${plan.web?'WEB L5 · test02':'WINDOWS L5'}　 /　${region==='1700'?'国内版':region==='1600'?'海外版':'区域未确认'}　 /　${esc(path.basename(dir))}</label><h1>${plan.title} · ${status}</h1><p>${esc(plan.info)}</p>${notes.map(n=>`<pre>${esc(n)}</pre>`).join('')}<a href="执行日志.txt">执行日志</a>${fs.existsSync(path.join(dir,'结果.json'))?'　<a href="结果.json">Vitest 记录</a>':''}　<a href="摘要.json">本轮摘要</a></header>
 <nav>${button('','本轮',rows.length)}${Object.entries(states).map(([k,s])=>button(k,s,counts[k])).join('')}<input placeholder="搜索编号或测试内容"></nav>${head}
 <footer>仅统计本次选择的用例。单击截图查看大图。登录由人工完成，报告不验证登录流程。截图可能包含业务信息，请妥善保管。</footer>
 <script>let k='';const q=document.querySelector('input');function show(){for(const a of document.querySelectorAll('article'))a.hidden=!!(k&&a.dataset.status!==k)||!a.textContent.toLowerCase().includes(q.value.toLowerCase());for(const b of document.querySelectorAll('button'))b.classList.toggle('on',b.dataset.k===k)}for(const b of document.querySelectorAll('button'))b.onclick=()=>{k=b.dataset.k;show()};q.oninput=show;show()</script></html>`;
 fs.writeFileSync(path.join(dir,'摘要.json'),JSON.stringify(result,null,2));
 fs.writeFileSync(path.join(dir,'双击查看报告.html'),html);
 console.log(`\n${status}　`+Object.entries(states).map(([k,s])=>`${s} ${counts[k]}`).join('　'));
 return ok;
}
