// Windows L5 presets. Every dispatched case must have an explicit stable ID.
const series=(prefix,first,last)=>Array.from({length:last-first+1},(_,n)=>prefix+String(first+n).padStart(3,'0'));
const w=(a,b=a)=>series('W-',a,b), d=(a,b=a)=>series('D-20-',a,b);
const startup=d(1,2);
const free=[...w(1),...w(10,17),...w(20,21),...w(23),...w(25),...w(50,55),...w(60,62),...w(70,73),...w(80,84)];
const full=[...d(1,4),...d(20,22),...d(29),...d(23),...d(30),...d(24,28),...d(40,46),...d(50,52),...w(1,2),...w(10,17),...w(20,28),...w(30,45),...w(50,55),...w(60,62),...w(70,73),...w(80,84)];
const webFull=full.filter(id=>id.startsWith('W-'));
const webFree=webFull.filter(id=>!/^W-0[34]/.test(id));
export const presets={
 '11':{web:true,title:'登录检查',ids:w(1),info:'检查国内版 test02 网页首页、登录状态、账号显示与输入框。首次登录请先运行 02。'},
 '12':{web:true,title:'免费回归',ids:webFree,info:'检查浏览器重开、首页、导航、积分、模型选择、附件、插件和设置等。会上传测试图片并移出输入框，不发送对话、不生成媒体、不聘用或删除。'},
 '13':{web:true,title:'对话测试',ids:w(30,32),paid:true,info:'在网页端新建两次会话并追问一次，核对模型和积分。'},
 '14':{web:true,title:'图片生成',ids:w(35),paid:true,info:'在网页端发起一次文生图，核对图片结果和积分。'},
 '15':{web:true,title:'视频生成',ids:w(36),paid:true,info:'在网页端发起一次文生视频，核对视频结果和积分。'},
 '16':{web:true,title:'完整回归',ids:webFull,paid:true,info:'Web 模块 22 综合回归：浏览器重开、对话、技能、数字员工、测试素材上传、图片和视频生成、剪贴板、点赞及本轮会话改名。最多 10 次计划发送。排除 W-063 聘用与 W-099 删除清理。'} ,
 '05':{title:'启动检查',ids:startup,info:'检查客户端冷启动、登录状态和主界面可交互性。'},
 '06':{title:'免费回归',ids:free,info:'检查首页、导航、积分显示、插件、数字员工和设置。未选择对话发送、媒体生成、聘用或删除。'},
 '07':{title:'对话测试',ids:w(30,32),paid:true,info:'两次新对话及一次追问，共 3 次发送，使用用例指定模型。'},
 '08':{title:'图片生成',ids:w(35),paid:true,info:'发起 1 次文生图。请在客户端中核对生成参数，按需自行批准工具调用。'},
 '09':{title:'视频生成',ids:w(36),paid:true,info:'发起 1 次文生视频。请在客户端中核对生成参数，按需自行批准工具调用。'},
 '10':{title:'完整回归',ids:full,paid:true,info:'串行运行模块 20 和 22。涉及重启、真实对话、技能、数字员工、上传测试素材、图片和视频生成、资源导出、收藏切换、剪贴板及本轮会话改名。保留会话，不自动聘用或删除。排除 7 条 TODO、W-063 聘用和 W-099 清理。'}
};
export function filters(plan){
 const files=[];
 if(plan.ids.some(id=>id.startsWith('D-')))files.push('specs/主流程回归/20-desktop-e2e.spec.ts');
 if(plan.ids.some(id=>id.startsWith('W-')))files.push('specs/主流程回归/22-main-flow.spec.ts');
 return [...files,'-t',`(?:^|\\s)(?:${plan.ids.join('|')})\\s`];
}
export function clean(text){return String(text??'').replace(/\x1b\[[0-9;]*m/g,'').replace(/https?:\/\/[^\s"'<>]+/gi,'[站点地址]').replace(/(?:bearer\s+|(?:token|cookie|authorization|password|ticket|uid)["']?\s*[:=]\s*["']?)[^\s,;]+/gi,'[已隐藏]').replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi,'[邮箱]').slice(0,2000)}
export function reason(text){
 const s=clean(text).trim();
 if(!s)return '';
 const hints=[
  [/Web 页面未处于已登录态|NAVOS_WEB_PROFILE_DIR/,'请先双击「02 登录国内版网页.cmd」完成登录，待测试浏览器自动关闭再重试。'],
  [/ProcessSingleton|SingletonLock|profile.*in use|launchPersistentContext/i,'请退出占用同一测试目录的 Chromium 窗口，检查浏览器安装后再试。'],
  [/net::ERR_|page.goto: Timeout/i,'网页加载失败，请确认可访问国内版 test02 测试环境。'],
  [/已在运行|单实例/,'先保存工作，从系统托盘完全退出 Navos，再双击入口。'],[/登录态未建立|未找到 Navos 主界面|登录超时/,'请在测试窗口中完成登录，并检查客户端能否正常进入首页。'],[/调试端口|connectOverCDP|BrowserContext/,'客户端连接失败。请检查安装包是否支持自动化，以及客户端是否提前退出。'],[/积分|扣减|账本/,'对照本轮任务和账本核实，避免重复提交。'],[/timeout|timed out|超时/i,'等待超时。请查看最后一步和截图，确认是否已产生业务结果。'],[/Target .*closed|page .*closed/i,'测试窗口提前关闭。'],[/assertion|expected|expect\(/i,'实际结果与用例预期不一致。']];
 return [hints.find(([p])=>p.test(s))?.[1],s].filter(Boolean).join('\n');
}
