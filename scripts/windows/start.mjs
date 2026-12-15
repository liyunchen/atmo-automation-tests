import fs from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {createInterface} from 'node:readline/promises';
import {presets,filters,clean,reason} from './plans.mjs';
import {report} from './report.mjs';
const code=process.argv[2];
const check=process.argv[3]==='--check';
const plan=presets[code];
if(!Object.hasOwn(presets,code)||process.argv.slice(3).some(v=>v!=='--check'))throw Error('请使用 05 至 16 的启动文件。');
const web=!!plan.web;
const label=web?'Web':'桌面';
const webProfile=path.join(homedir(),'.navos-test-web-cn');
const webUrl='https://test02-navos-pro-web.tec-develop.cn/1700/assistant/home';
const root=fileURLToPath(new URL('../../',import.meta.url));
const config=path.join(root,'桌面测试设置.json');
const windowsCopy=path.resolve(root,'../../Navos-脚本教程');
const hasNativeDeps=dir=>['@rollup/rollup-win32-'+process.arch+'-msvc','@esbuild/win32-'+process.arch].every(dep=>fs.existsSync(path.join(dir,'node_modules',dep)));
const runtime=process.platform==='win32'&&!hasNativeDeps(root)&&hasNativeDeps(windowsCopy)?windowsCopy:root;
process.chdir(runtime);
let exe,region;
const base=path.resolve('报告');
const date=new Date();
const stamp=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().replaceAll(':','-').replace('T',' ').replace('Z','');
const dir=path.join(base,`${stamp} ${code} ${web?'Web端-':''}${plan.title}`);
const log=path.join(dir,'执行日志.txt');
const target=path.join(dir,'双击查看报告.html');
const out=msg=>{console.log(msg);if(!check)fs.appendFileSync(log,msg+'\n')};
const lock=createServer();
let issue='',exit=2;
function running(){
 const result=spawnSync('tasklist.exe',['/FI','IMAGENAME eq navos.exe','/FO','CSV','/NH'],{encoding:'utf8',windowsHide:true});
 if(result.status!==0)throw Error('无法检查 Navos 是否运行，请查看系统进程权限。');
 return /"navos\.exe"/i.test(result.stdout);
}
async function run(env){
 const args=['scripts/框架/run-layer.mjs','L5',...filters(plan),'--reporter=verbose','--reporter=json','--outputFile='+path.join(dir,'结果.json'),'--retry=0'];
 return new Promise((resolve,reject)=>{
   const child=spawn(process.execPath,args,{env,stdio:['ignore','pipe','pipe']});
   let last=Date.now(),seen=0,progress=0;
   const events=path.join(dir,'进度.jsonl');
   function showProgress(){
     if(!fs.existsSync(events))return;
     const lines=fs.readFileSync(events,'utf8').split('\n');
     while(seen<lines.length-1){
       const e=JSON.parse(lines[seen++]);
       const label=e.kind==='start'?'['+(++progress)+'/'+plan.ids.length+'] ':'';
       out(clean((web?'[Web] ':'[桌面] ')+label+(e.kind==='start'?'':e.id+' ')+e.text));last=Date.now();
     }
   }
   const ticker=setInterval(showProgress,400);
   for(const stream of [child.stdout,child.stderr]){
     stream.setEncoding('utf8');let pending='';
     stream.on('data',text=>{const lines=(pending+text).split(/\r?\n/);pending=lines.pop();for(const s of lines){if(s.trim()){out(clean(s));last=Date.now()}}});
     stream.on('end',()=>{if(pending)out(clean(pending))});
   }
   const timer=setInterval(()=>{if(Date.now()-last>=19000)out(`等待${web?'网页':'客户端'}或模型返回中，已运行 ${Math.floor((Date.now()-date.getTime())/1000)} 秒。`)},20000);
   child.once('error',e=>{clearInterval(timer);clearInterval(ticker);reject(e)});child.once('close',status=>{clearInterval(timer);clearInterval(ticker);showProgress();resolve(status??2)});
 });
}
async function start(){
 out(`Navos  ${label}回归  ${code} · ${plan.title}  /  本轮 ${plan.ids.length} 项`);
 if(web){
   region='1700';
   out(`国内版 test02 · Chromium 可见窗口 · 执行目录 ${runtime}\n${plan.info}\n${plan.ids.join(' · ')}`);
 }else{
 out('配置文件 '+config+'\n执行目录 '+runtime);
 try{const settings=JSON.parse(fs.readFileSync(config,'utf8').replace(/^\uFEFF/,''));exe=settings.executable;region=String(settings.region)}catch{throw Error('桌面测试设置.json 缺失或格式错误。路径请使用正斜杠，例如 D:/rj/navos/navos.exe。')}
 if(!['1600','1700'].includes(region))throw Error('请将桌面测试设置.json 中的 region 设置为 1700 或 1600。');
 out(`${region==='1700'?'国内版':'海外版'}  ${region}   ${exe}\n${plan.info}\n${plan.ids.join(' · ')}`);
 if(process.platform!=='win32'||typeof exe!=='string'||!path.isAbsolute(exe)||path.basename(exe).toLowerCase()!=='navos.exe'||!fs.statSync(exe,{throwIfNoEntry:false})?.isFile())throw Error('未找到客户端，请检查桌面测试设置.json 中的 executable 路径。');
 }
 const media=[];
 if(plan.ids.includes('W-028'))media.push('fixtures/media-catalog/ok_500x500.jpg');
 if(plan.ids.includes('W-037'))media.push('fixtures/media-catalog/real_cat.jpg','fixtures/media-catalog/2110011724780969984_c46c021b.mp4');
 for(const f of ['node_modules/vitest/vitest.mjs','scripts/框架/run-layer.mjs',...filters(plan).slice(0,-2),...media])if(!fs.existsSync(f))throw Error(`缺少 ${f}`);
 if(!hasNativeDeps(runtime))throw Error('未找到 Windows 版 Rollup 或 esbuild，请检查教程目录中的依赖。');
 const load=createRequire(path.resolve('package.json'));
 load('rollup');load('esbuild').transformSync('let a = 1');load('playwright');
 if(web){
   if(!fs.existsSync(load('playwright').chromium.executablePath()))throw Error('缺少 Chromium，请在教程目录运行 npm.cmd run pw:install。');
   if(!fs.statSync(webProfile,{throwIfNoEntry:false})?.isDirectory())throw Error('请先在教程目录双击「02 登录国内版网页.cmd」，待登录窗口自动关闭后再试。');
   if(check){out('Web 预检完成，未启动浏览器，未验证登录有效性。');return 0}
   await new Promise((resolve,reject)=>{lock.once('error',()=>reject(Error('已有一轮 Web 测试正在执行，请等待结束。')));lock.listen('\\\\.\\pipe\\navos-l5-web-local',resolve)});
 }else{
 const open=running();
 if(check){out(`预检完成，未启动客户端。${open?'当前客户端已在运行，实测前请从托盘退出。':'当前未检测到运行中的客户端。'}`);return 0}
 await new Promise((resolve,reject)=>{lock.once('error',()=>reject(Error('已有一轮 Windows 回归正在执行。')));lock.listen('\\\\.\\pipe\\navos-l5-desktop-local',resolve)});
 if(open)throw Error('检测到 Navos 已在运行。脚本没有关闭你的窗口。');
 }
 if(plan.paid){
   const previous=fs.readdirSync(base).filter(f=>fs.existsSync(path.join(base,f,'待核实提交.txt')));
   if(previous.length)out(`注意：历史运行 ${previous.at(-1)} 有提交待核实，请先确认先前任务。`);
   out(`将使用${web?'02 登录的网页测试账号':'当前测试账号'}，可能真实扣除积分。测试脚本不设扣费上限。请先核对测试账号、版本与余额。`);
   if(!process.stdin.isTTY)throw Error('付费入口只能在交互窗口手动确认。');
   const ask=createInterface({input:process.stdin,output:process.stdout});
   const confirmation=previous.length?'CHECKED '+code:code;
   try{
    const reply=await ask.question(`确认已核对并启动新的付费测试请输入 ${confirmation} 后回车，其他输入取消：`);
    if(reply.trim()!==confirmation)throw Error('已取消，未发起业务。');
   }finally{ask.close()}
 }
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^NAVOS_|^NODE_V8_COVERAGE$/i.test(k)));
 Object.assign(env,{NO_COLOR:'1',NAVOS_ROUTE_PREFIX:region,NAVOS_FIXED_MODEL:region==='1700'?'default-cn':'default-global',NAVOS_WINDOWS_REPORT:dir,NAVOS_WINDOWS_IDS:plan.ids.join(','),NAVOS_WINDOWS_PAID:plan.paid?code:'',NAVOS_E2E_ACCEPT_MATERIAL_TERMS:'0',NAVOS_E2E_CLEANUP:'0',NAVOS_E2E_HIRE_LOOP:'0'});
 if(web){
   Object.assign(env,{NAVOS_L5_TARGET:'web',NAVOS_WEB_BASE_URL:webUrl,NAVOS_WEB_PROFILE_DIR:webProfile,NAVOS_WEB_HEADLESS:'0'});
   out('正在打开测试浏览器。登录过期时请重新运行 02；如出现工具调用或条款，请在网页中自行核对。');
   return run(env);
 }
 out('统一登录模式：使用当前 Windows 用户的 Navos 默认配置，和浏览器回调保持一致。请使用专用测试账号。看到账号确认框后核对左下角账号，选择“是”才开始测试。');
 Object.assign(env,{NAVOS_L5_TARGET:'desktop',NAVOS_APP_EXECUTABLE:exe,NAVOS_E2E_AUTH_MODE:'interactive-desktop',NAVOS_E2E_REAL_PROFILE:'1'});
 // Navos on Windows can also expose an unresponsive empty Electron page at startup.
 env.NAVOS_CDP_HIDE_BLANK_PAGES='1';
 out('正在启动测试客户端。若出现登录页，请手动登录测试账号。请留意客户端内的工具确认提示。');
 return run(env);
}
if(!check){fs.mkdirSync(dir,{recursive:true});console.log(`本轮报告目录 ${dir}`)}
try{exit=await start()}catch(e){issue=reason(e.message);out(issue)}finally{if(lock.listening)lock.close()}
if(!check){
 const ok=report(dir,plan,region,exit,issue);
 if(!ok&&exit===0)exit=1;
 console.log(`报告已保存 ${target}`);
 if(process.stdin.isTTY)spawn('explorer.exe',[target],{stdio:'ignore',detached:true}).on('error',()=>console.log('请手动打开报告')).unref();
}
process.exitCode=exit;
