import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {pathToFileURL,fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';import assert from 'node:assert/strict';import {chromium} from 'playwright';
import {report,compile} from './report.mjs';import {presets,filters} from './plans.mjs';
process.chdir(fileURLToPath(new URL('../../',import.meta.url)));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'navos-report-check-'));
const plan={web:process.argv.includes('--web'),title:'本地测试',info:'不调用客户端',ids:['W-001','W-002','W-010','W-030','W-031','W-032']};
const res=spawnSync(process.execPath,['node_modules/vitest/vitest.mjs','run','--config','scripts/windows/local.config.ts','--reporter=json','--outputFile='+path.join(dir,'结果.json')],{encoding:'utf8',env:{...process.env,NAVOS_LOCAL_FIXTURE:'1',NAVOS_WINDOWS_REPORT:dir,NAVOS_L5_TARGET:process.argv.includes('--web')?'web':'desktop',NAVOS_WINDOWS_IDS:plan.ids.join(','),NAVOS_TEST_LAYER:'L5',NAVOS_WINDOWS_PAID:process.argv.includes('--web')?'16':'10'}});
console.log(dir);if(!fs.existsSync(path.join(dir,'结果.json')))throw Error(res.stderr);
assert.equal(res.status,1);assert.equal(report(dir,plan,'1700',res.status,''),false);
const result=compile(dir,plan,res.status);assert.deepEqual(result.counts,{passed:2,failed:1,skipped:2,unknown:1,missed:0});
assert.ok(fs.statSync(path.join(dir,'W-001-1.jpg')).size>0);assert.ok(fs.statSync(path.join(dir,'W-002-1.jpg')).size>0);
const browser=await chromium.launch();try{const page=await browser.newPage();let errors=[];page.on('pageerror',e=>errors.push(e));await page.goto(pathToFileURL(path.join(dir,'双击查看报告.html')).href);await page.locator('button[data-k=failed]').click();assert.equal(await page.locator('article:visible').count(),1);await page.locator('article:visible img').scrollIntoViewIfNeeded();await page.waitForFunction(()=>[...document.querySelectorAll('article:not([hidden]) img')].every(img=>img.naturalWidth>0));await page.locator('button').first().click();await page.locator('input').fill('W-030');assert.equal(await page.locator('article:visible').count(),1);assert.equal(errors.length,0)}finally{await browser.close()}
const all=presets['10'].ids;
for(const [code,p] of Object.entries(presets)){
 const pattern=new RegExp(filters(p).at(-1));assert.deepEqual(all.filter(id=>pattern.test(`套件 ${id} [P0] 样例`)).sort(),p.ids.slice().sort());
 assert(!pattern.test('W-099 禁止自动清理'));assert(!pattern.test('W-063 不聘用'));
 if(!p.paid)assert.ok(!p.ids.some(id=>/W-03.|D-20-003/.test(id)));
 console.log(code,p.ids.length,'用例筛选检查通过');
}
console.log('本地报告、截图、筛选、跳过、未知结果拦截验证通过。');
