// No Navos instance or business calls. A deliberate failed assertion exercises the report.
import {chromium, type Browser, type Page} from 'playwright';
import {it,describe,expect,beforeAll,afterAll} from 'vitest';
import {desktopHooks,step,markSkipped,beforeSend,received} from '../../fixtures/windows-run.ts';
import {waitForDesktopLogin} from '../../fixtures/auth-provider.ts';
if(process.env.NAVOS_LOCAL_FIXTURE!=='1')throw Error('Use node scripts/windows/verify.mjs');
describe('离线报告验证',()=>{
 let browser:Browser, page:Page;
 beforeAll(async()=>{browser=await chromium.launch();page=await browser.newPage();await page.setContent('<h1>Local report fixture</h1>')});
 afterAll(async()=>{await browser?.close()});
 desktopHooks(()=>page);
 it('W-001 [P0] 离线通过',async()=>{
   expect(()=>beforeSend()).toThrow('未确认发送');
   step('验证登录弹窗、假登录侧栏与登录完成');
   await page.setContent(`<aside class="left-sidebar"><div class="sidebar-bottom"><span class="user-profile">测试用户</span></div>
     <div class="sidebar-nav"><button class="nav-item" onclick="this.remove()">新对话</button></div></aside>
     <div id="login">统一登录</div><div id="mask" style="position:fixed;inset:0"></div>`);
   await expect(waitForDesktopLogin(page,1600)).rejects.toThrow('登录超时');
   await expect(waitForDesktopLogin(page,7000,()=>true)).rejects.toThrow('两个独立 Navos 窗口');
   await page.locator('#login').evaluate(el=>el.remove());
   await expect(waitForDesktopLogin(page,1600)).rejects.toThrow('登录超时');
   await page.locator('#mask').evaluate(el=>el.remove());
   await waitForDesktopLogin(page,5000);
   expect(await page.locator('.nav-item').count()).toBe(1);
 });
 it('W-002 [P0] 离线失败',()=>{expect(1,'验证错误显示 <script>bad()</script>').toBe(2)});
 it('W-010 [P0] 离线跳过',()=>markSkipped('不适用'));
 it('W-030 [P0] 本地标记写入和正常回执',()=>{beforeSend();received()});
 it('W-031 [P0] 无回执',()=>{beforeSend();expect(()=>beforeSend()).toThrow()});
 it('W-032 [P0] 必须被阻止',()=>{throw Error('不应执行')});
});
