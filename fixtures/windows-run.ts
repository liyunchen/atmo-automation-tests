import {beforeEach,afterEach} from 'vitest';
import {renameSync,appendFileSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Page} from 'playwright';
const dir=process.env.NAVOS_WINDOWS_REPORT;
export const desktopRun=!!dir && process.env.NAVOS_TEST_LAYER==='L5' && process.env.NAVOS_L5_TARGET==='desktop';
export const webRun=!!dir && process.env.NAVOS_TEST_LAYER==='L5' && process.env.NAVOS_L5_TARGET==='web';
export const guidedRun=desktopRun||webRun;
let id='', skipTask:(()=>void)|undefined, lastShot=0;
function record(kind:string,text:string,file?:string){
 if(!guidedRun)return;
 appendFileSync(join(dir!,'进度.jsonl'),JSON.stringify({time:Date.now(),id,kind,text,file})+'\n');

}
export function step(text:string){record('step',text)}
export function markSkipped(text:string){if(guidedRun&&skipTask){record('skip',text);skipTask()}}
export async function shot(page:Page,label:string){
 if(!guidedRun||!id||!page||page.isClosed())return;
 const file=`${id}-${++lastShot}.jpg`;
 try{await page.screenshot({path:join(dir!,file),type:'jpeg',quality:72,timeout:4000,mask:[page.locator('input[type=password],.user-profile,.header-user-info,.account-email')]});record('shot',label,file)}
 catch{record('warning',`${label}截图未取得`)}
}
export async function ready(page:Page){
 if(webRun){
   const url=new URL(page.url());
   if(url.origin!==new URL(process.env.NAVOS_WEB_BASE_URL!).origin||!url.pathname.startsWith('/1700/'))throw Error('当前网页不是预期的国内版测试环境，请先运行 02 重新登录。');
   await page.locator('aside.left-sidebar .sidebar-bottom .user-profile').first().waitFor({state:'visible',timeout:30000})
     .catch(()=>{throw Error('Web 页面未处于已登录态或首页未加载，请检查测试环境后运行 02。')});
   if(await page.getByText('统一登录',{exact:true}).first().isVisible())throw Error('Web 页面未处于已登录态，请重新运行 02。');
   step('Web 首页已就绪，国内版 test02');
   return;
 }
 if(!desktopRun)return;
 const prefix=process.env.NAVOS_ROUTE_PREFIX;
 const url=new URL(page.url());
 if(url.protocol!=='https:'||!url.pathname.startsWith(`/${prefix}/`))throw new Error(`当前客户端与所选区域不一致，请检查客户端版本与区域（选定 ${prefix}）。`);
 step(`客户端主界面就绪，区域 ${prefix}`);
}
export function beforeSend(){
 if(!guidedRun)return;
 const code=process.env.NAVOS_WINDOWS_PAID??'';
 const allowed:Record<string,RegExp>=webRun
   ? {'13':/^W-03[0-2]$/,'14':/^W-035$/,'15':/^W-036$/,'16':/^W-03\d$/}
   : {'07':/^W-03[0-2]$/,'08':/^W-035$/,'09':/^W-036$/,'10':/^(W-03\d|D-20-003)$/};
 if(!Object.hasOwn(allowed,code)||!allowed[code].test(id))throw new Error('本次未确认发送，已阻止提交');
 const flag=join(dir!,'待核实提交.txt');
 writeFileSync(flag,id,{flag:'wx'});
 record('submit','即将发送一次。等待业务回执，不自动重发。');
}
export function received(){
 if(!guidedRun)return;
 const flag=join(dir!,'待核实提交.txt');
 if(existsSync(flag)&&readFileSync(flag,'utf8')===id){
   renameSync(flag,join(dir!,`${id}-收到回执.txt`));record('receipt','已观察到业务回执，继续核对断言');
 }
}
export function desktopHooks(getPage:()=>Page){
 if(!guidedRun)return;
 const ids=(process.env.NAVOS_WINDOWS_IDS??'').split(',');
 beforeEach(({task,skip})=>{
  id=task.name.split(' ')[0];skipTask=skip;lastShot=0;
  if(!ids.includes(id))throw new Error('用例不在本次白名单内，已拦截');
  record('start',task.name);
  if(existsSync(join(dir!,'待核实提交.txt'))){markSkipped('前一笔发送尚无可信回执，本轮停止后续操作');return}

 });
 afterEach(async ({task})=>{
   if(task.result?.state==='skip'){id='';skipTask=undefined;return}
   const ok=task.result?.state==='pass';
   await shot(getPage(),ok?'成功现场':'失败现场');
   record(ok?'pass':'fail',ok?'通过':'失败，请查看错误和截图');
   id='';skipTask=undefined;
 },10000);
}
