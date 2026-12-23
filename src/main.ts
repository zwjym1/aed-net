import './ui/styles.css';
import data from '../data/aed_net_presets_payload.json';
import type { AedConstraints, AedPresetPayload } from './types/aed';
import { buildEffectiveScene, initApp } from './ui/app';
import { preparePresetRuntime, evaluatePlan3D, evaluatePlan2D, type PlanEvaluation, type PresetRuntime } from './ui/coverageEngine';
import { solveMclpGreedy2Opt } from './core/mclpSolver';
import { compileConstraintsAsync, detectConstraintIntents } from './ai/constraintCompiler';
import { finalizeCompiledConstraints, validateConstraintDraft } from './ai/constraintValidation';
import { CampusScene3D, type ViewMode } from './scene/CampusScene3D';
import { rescue, type Rescue } from './scene/rescue';
import { floatingHud, icon } from './components/FloatingHud';
import { EcgMonitor } from './components/EcgMonitor';
import { XRayDrawer } from './components/XRayDrawer';
import { sound } from './utils/sound';
import { mountCampusRiskPanel } from './ui/campusRiskPanel';
import { initCampusRealView } from './ui/campusRealView';

mountCampusRiskPanel();
const el=(id:string)=>document.getElementById(id)!;
window.addEventListener('hashchange',()=>location.reload());
if(location.hash==='#campus') {
  el('studio').hidden=true;el('classic').hidden=true;
  const campusView=el('campus-real-view');
  campusView.hidden=false;
  initCampusRealView(campusView);
  el('boot-screen').classList.add('is-done');
} else if(location.hash==='#classic'||location.hash==='#engineer') {
  el('classic').hidden=false;el('studio').hidden=true;initApp();
  if(location.hash==='#engineer')el('open-engineer').click();
} else {
  floatingHud(data.presets as AedPresetPayload['presets']);
  try { start(new CampusScene3D(el('stage'))); }
  catch(error){
    el('stage').innerHTML='<a href="#classic" style="position:absolute;top:50%;left:40%">三维场景无法启动，请打开原版蓝图</a>';
    console.error(error);
  }
  el('boot-screen').classList.add('is-done');
}

function start(scene:CampusScene3D){
  const {presets}=data as unknown as AedPresetPayload;
  const drawer=new XRayDrawer(el('drawer'),()=>xray(false));
  const metric=el('metric-optimal3d');
  const metricHome=metric.parentElement!;
  const summary=document.createElement('div');
  summary.className='xr-row';summary.append('最优布点 · 真实覆盖率',metric);
  el('drawer').querySelector('.xr-section')!.prepend(summary);
  const engineer=el('open-engineer');
  const original=engineer.cloneNode(true) as HTMLElement;
  engineer.replaceWith(original);
  original.removeAttribute('id');
  engineer.className='blueprint-link';
  engineer.textContent='原版蓝图 ↗';
  engineer.onclick=()=>{
    window.onkeydown=null;
    window.removeEventListener('pagehide',leave);
    dispose();
    metricHome.append(metric);
    engineer.className=original.className;engineer.textContent=original.textContent;
    engineer.onclick=null;original.replaceWith(engineer);
    el('studio').hidden=true;el('classic').hidden=false;
    history.pushState(null,'','#engineer');
    initApp();engineer.click();
  };
  el('studio').append(engineer);
  const ecg=new EcgMonitor(el('monitor'),optimize,clear);
  const input=el('command').querySelector('input')!;
  const choices=document.querySelectorAll<HTMLButtonElement>('[data-scene]');
  let base=presets[0],runtime:PresetRuntime,plan:PlanEvaluation;
  let constraints:AedConstraints|null=null;
  let flat=false,spread=false,optimal=false;
  let run:{path:Rescue,start:number,done:boolean,picked:boolean}|undefined;
  let tactical=false,priorTheme=false;
  const modes:ViewMode[]=['god','chase','fpv'];
  function theme(on:boolean){
    if(on!==tactical){scene.theme.switch(on);sound.scan()}
    tactical=on;el('studio').classList.toggle('tactical',on);
    pressed('realistic',!on);pressed('tactical',on);
  }
  function camera(mode:ViewMode){
    scene.mode=mode;
    modes.forEach(id=>pressed(id,id===mode));
    if(mode!=='god'&&(spread||flat))view(false,false,550);
  }
  let next:{at:number,fn:()=>void}|undefined;
  let request=0,toast=0;
  let meter={start:0,from:0,to:0};
  const pressed=(id:string,on:boolean)=>el(id).setAttribute('aria-pressed',String(on));
  function tell(msg:string){
    el('feedback').textContent=msg;el('feedback').hidden=false;toast=performance.now()+3200;
  }
  function cancel(){request++;next=undefined;el('feedback').hidden=true}
  function clear(){cancel();ecg.hide();scene.route();drawer.route(null);run=undefined}
  function xray(on:boolean){
    if(on)priorTheme=tactical;
    theme(on||priorTheme);scene.xray=on;drawer.setOpen(on);pressed('xray',on);
  }
  function score(animate=true){
    const value=flat?evaluatePlan2D(runtime,plan.aedNodeIds).coverage.coveragePct:plan.coverage.coveragePct;
    const from=animate?parseFloat(el('coverage').textContent||''):value;
    meter={start:performance.now(),from:Number.isFinite(from)?from:value,to:value};
    const old=runtime.baseline3D.coveragePct;
    el('before').textContent=optimal&&!flat?`${old.toFixed(2)}% →`:'';
    el('gain').textContent=optimal&&!flat?`+${(value-old).toFixed(2)}%`:'';
    el('caption').textContent=flat?'平面覆盖率 · 忽略楼层与门禁':'真实 4 分钟救活覆盖率';
    el('optimize').querySelector('span')!.textContent=optimal?'对比原始布点':'一键最优布点';
    el('coverage').textContent=`${meter.from.toFixed(2)}%`;
    document.querySelector<HTMLElement>('.legend')!.style.visibility=flat?'hidden':'';
  }
  function view(planar:boolean,expanded:boolean,ms=1100){
    flat=planar;spread=expanded;
    pressed('flat',flat);pressed('real',!flat);pressed('layers',spread);
    scene.view(flat,spread,ms);score(ms!==0);
  }
  function solve(){
    const t=performance.now();
    runtime.optimal=solveMclpGreedy2Opt(runtime.preset,runtime.matrix,runtime.physics.tGoldenSec);
    drawer.refresh(runtime,constraints,performance.now()-t);
    metric.textContent=`${runtime.optimal.coveragePct.toFixed(2)}%`;
  }
  function load(c:AedConstraints|null=null,auto=false){
    clear();camera('god');constraints=c;optimal=auto;
    const effective=buildEffectiveScene(base,c);
    runtime=preparePresetRuntime(effective.preset,effective.physics);
    solve();plan=evaluatePlan3D(runtime,auto?runtime.optimal.selectedNodeIds:runtime.preset.baselineAeds.slice(0,runtime.preset.budgetK));
    scene.load(runtime,effective.layoutPreset,plan);
    choices.forEach((b,i)=>b.setAttribute('aria-pressed',String(presets[i]===base)));
    view(false,false,0);
  }
  function incident(id:string,replay=false,detour=''){
    clear();if(flat)view(false,true);
    const path=rescue(runtime,plan,id,detour);
    run={path,start:performance.now(),done:false,picked:false};
    scene.route(path);drawer.route(path.stats);ecg.show(path.stats.label,runtime.physics.tGoldenSec,replay);
  }
  function optimize(){
    const last=run?.done?run.path:undefined;
    const failed=last&&last.stats.total>runtime.physics.tGoldenSec;
    const replay=failed&&!optimal;
    const previous=scene.mode;
    clear();camera('god');if(flat)view(false,false);
    function place(){
      optimal=!optimal;
      if(optimal)solve();
      plan=evaluatePlan3D(runtime,optimal?runtime.optimal.selectedNodeIds:runtime.preset.baselineAeds.slice(0,runtime.preset.budgetK));
      scene.changePlan(plan);score();
      if(replay&&last)next={at:performance.now()+500,fn:()=>{camera(previous);incident(last.victim.nodeId,true)}};
    }
    if(previous!=='god'&&last)next={at:performance.now()+800,fn:place};else place();
  }
  scene.tick=now=>{
    if(now>=toast)el('feedback').hidden=true;
    if(next&&now>=next.at){const fn=next.fn;next=undefined;fn()}
    if(meter.from!==meter.to){
      const t=Math.min(1,Math.max(0,(now-meter.start)/550));
      el('coverage').textContent=`${(meter.to+(meter.from-meter.to)*(1-t)**3).toFixed(2)}%`;
      if(t===1)meter.from=meter.to;
    }
    if(!run||run.done)return;
    const {path,start}=run;
    const total=path.stats.total;
    const prep=path.legs.find(l=>l.from===l.to);
    const travel=total-path.stats.prep;
    const duration=Math.min(6500,4500+travel*5);
    const ms=Math.max(0,now-start);
    run.done=!prep||ms>=duration;
    let seconds=total;
    if(prep&&!run.done){
      // 将真实开箱段映射到 350ms，其他边按内核耗时等比例放映。
      const rate=travel/(duration-350);
      const arrival=travel?prep.start/rate:0;
      if(ms>=arrival&&!run.picked){run.picked=true;sound.pickup()}
      seconds=!travel?total*ms/duration:ms<arrival?ms*rate:ms<arrival+350?
        prep.start+(ms-arrival)*path.stats.prep/350:prep.end+(ms-arrival-350)*rate;
    }
    const leg=path.legs.find(l=>l.end>seconds);
    const stage=leg?.note==='绕行楼梯'?'门禁绕行':leg?.stage??'抵达倒地点';
    scene.progress(seconds);ecg.update(seconds,stage,run.done,run.done&&!optimal);
  };
  async function apply(raw:string,night=false){
    cancel();const token=request;
    const text=raw.trim();
    if(!text||/^(清空|重置|解锁|恢复原始布点)$/.test(text)){load();return}
    const north=/北门/.test(text)&&/锁|封/.test(text);
    const normalized=text.replace(/(?:加|\+)\s*(\d+)\s*台/,(_,n)=>`放${runtime.preset.budgetK+Number(n)}台`)
      .replace(/锁闭北门|封锁北门|北门上锁|锁北门/g,'封锁北侧楼梯');
    const draft=validateConstraintDraft(normalized);
    if(!draft.ok){tell(draft.message);return}
    const env=import.meta.env as Record<string,string|undefined>;
    const compiled=await compileConstraintsAsync(normalized,{preset:base,apiKey:env.VITE_CONSTRAINT_API_KEY?.trim(),endpoint:env.VITE_CONSTRAINT_ENDPOINT?.trim()});
    if(token!==request)return;
    const result=finalizeCompiledConstraints(normalized,compiled,base);
    if(!result.constraints){tell(result.message);return}
    const old=plan;
    const budget=detectConstraintIntents(normalized).budget;
    if(!budget&&!night)result.constraints.budgetK=runtime.preset.budgetK;
    if(budget&&constraints&&!compiled.lockedEdges.length)result.constraints.lockedEdges=constraints.lockedEdges;
    load(result.constraints,budget||(!night&&optimal));
    if(night){
      const delayed=base.nodes.map(n=>({id:n.nodeId,t:plan.responseByNode.get(n.nodeId)!,before:old.responseByNode.get(n.nodeId)!})).filter(n=>n.t>n.before+1).sort((a,b)=>(b.t-b.before)-(a.t-a.before));
      const node=delayed.find(n=>isFinite(n.t)&&n.t>runtime.physics.tGoldenSec)??delayed.find(n=>isFinite(n.t))??delayed[0];
      camera('chase');
      if(node)next={at:performance.now()+700,fn:()=>{
        incident(node.id,false,'绕行楼梯');
        tell(`楼梯封锁 · ${node.before.toFixed(1)}s → ${isFinite(node.t)?node.t.toFixed(1)+'s':'不可达'}`);
      }};
    }
    tell(`${north?'无独立北门，应用北侧楼梯封锁规则':night?'夜间锁门':`已应用 · ${runtime.preset.budgetK} 台 AED`} · ${old.coverage.coveragePct.toFixed(2)}% → ${plan.coverage.coveragePct.toFixed(2)}%`);
  }
  function demo(i:number){
    load();
    if(i===0){view(true,false);next={at:performance.now()+2300,fn:()=>view(false,true)};return}
    if(i===2){theme(true);void apply('封锁西侧楼梯',true);return}
    const after=evaluatePlan3D(runtime,runtime.optimal.selectedNodeIds);
    const node=base.nodes.filter(n=>plan.responseByNode.get(n.nodeId)!>runtime.physics.tGoldenSec&&after.stateByNode.get(n.nodeId)!.covered).sort((a,b)=>b.z-a.z)[0];
    if(node){camera('fpv');incident(node.nodeId)}
    else tell('当前布点没有可逆转的超时点');
  }
  el('studio').addEventListener('pointerdown',e=>{sound.unlock();if((e.target as Element).closest('button'))sound.tap()},true);
  scene.onPick=id=>incident(id);scene.onDrag=()=>{next=undefined};
  choices.forEach((button,i)=>button.onclick=()=>{base=presets[i];input.value='';load()});
  document.querySelectorAll<HTMLButtonElement>('[data-demo]').forEach((b,i)=>b.onclick=()=>demo(i));
  el('layers').onclick=()=>{cancel();camera('god');view(false,!spread,550)};
  el('realistic').onclick=()=>theme(false);el('tactical').onclick=()=>theme(true);
  for(const id of modes)el(id).onclick=()=>{
    camera(id);
    if(!run&&id!=='god')tell('点击房间，开始跟跑');
  };
  el('xray').onclick=()=>xray(!scene.xray);
  el('sound').onclick=()=>{const on=sound.toggle();el('sound').innerHTML=icon(on?'audio':'mute');el('sound').setAttribute('aria-label',on?'关闭音效':'开启音效')};
  el('flat').onclick=()=>{clear();camera('god');view(true,false)};
  el('real').onclick=()=>{cancel();view(false,spread)};
  el('optimize').onclick=optimize;
  el('command').onsubmit=e=>{e.preventDefault();void apply(input.value);input.value='';input.blur()};
  el('add').onclick=()=>void apply('加 1 台 AED');el('lock').onclick=()=>void apply('锁闭北门');
  window.onkeydown=e=>{
    if(e.target===input||e.repeat)return;
    if(e.ctrlKey||e.metaKey||e.altKey)return;
    if(e.key.toLowerCase()==='t'){sound.unlock();theme(!tactical)}
    if(/^[123]$/.test(e.key))el(modes[Number(e.key)-1]).click();
    if(e.key.toLowerCase()==='e')el('layers').click();
    if(e.key==='Escape'){if(scene.xray)xray(false);else clear()}
  };
  let importToken=0;
  const files=el('geo-import') as HTMLInputElement;
  async function importCampus(source:File|Response){
    const token=++importToken;
    try{
      const data=JSON.parse(await source.text());
      if(token!==importToken)return;
      if(data?.type!=='FeatureCollection'||!Array.isArray(data.features))throw Error();
      const message=scene.importMap(data);
      if(source instanceof File)tell(message);
    }catch{if(source instanceof File&&token===importToken)tell('导入失败，请选择有效的校园 GeoJSON')}
  }
  files.onchange=()=>{if(files.files?.[0])void importCampus(files.files[0]);files.value=''};
  window.ondragover=e=>e.preventDefault();
  window.ondrop=e=>{e.preventDefault();const file=e.dataTransfer?.files[0];if(file)void importCampus(file)};
  function dispose(){importToken++;window.ondrop=window.ondragover=null;cancel();scene.dispose();ecg.dispose();sound.dispose()}
  function leave(e:PageTransitionEvent){if(!e.persisted)dispose()}
  window.addEventListener('pagehide',leave);
  theme(false);load();
  if(location.protocol!=='file:')void fetch('/campus.geojson',{headers:{Accept:'application/geo+json,text/html'}})
    .then(r=>{if(!importToken&&r.ok&&!r.headers.get('content-type')?.includes('text/html'))return importCampus(r)})
    .catch(()=>{});
}
