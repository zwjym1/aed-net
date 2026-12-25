import './styles/designTokens.css'
import './styles/dispatch.css'
import raw from '../data/campus_qilu_changqing.geojson?raw'
import presets from '../data/aed_net_presets_payload.json'
import {buildCampusGraph,type CampusGeoJson,type CampusGraph,type CampusAedFacilityType} from './kernel/campusGraph'
import type {LivePlacementEvaluation} from './kernel/reachabilityCache'
import {CAMPUS_PERIODS,FACILITY_COST_WAN,type PeriodId} from './kernel/spatiotemporalMclp'
import {documentPng} from './export/documentPng'
import {changqingCampus} from './data/changqingCampus'
import {BUILDING_COVERAGE_CALIBERS,Dispatch,facilityActionLabel,type BudgetPlanResult,type FacilityOperation,type GoalSeekResult,type PlanFocus} from './app/dispatchWorkflow'
import {FIELD_EXTRA_OBSERVATIONS,FIELD_VALIDATION_RECORDS} from './data/fieldValidation'
import {sandtable} from './render/Sandtable'
import {OnboardingTour} from './ui/onboardingTour'
import {audio} from './ui/dispatchAudio'

const $=(s:string)=>document.querySelector<HTMLElement>(s)!,menu=$('#campus') as HTMLSelectElement,file=$('input') as HTMLInputElement
const tour=new OnboardingTour({container:document.body})
const esc=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const time=(s:number)=>Number.isFinite(s)?`${Math.floor(Math.ceil(s)/60)}分${String(Math.ceil(s)%60).padStart(2,'0')}秒`:'无可用路线'
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)')
function syncSound(){
 for(const channel of ['effects','music'] as const){
  const button=$('#'+channel)
  button.setAttribute('aria-pressed',String(audio[channel]))
  button.title=`${button.getAttribute('aria-label')}：${audio[channel]?'开':'关'}`
 }
}
syncSound()
for(const event of ['pointerdown','keydown'])document.addEventListener(event,()=>audio.unlock(),true)
let feedbackTimer:number
function downloaded(){
 audio.play('export')
 const status=$('#feedback')
 status.textContent='已生成文件，下载已发起'
 clearTimeout(feedbackTimer)
 feedbackTimer=window.setTimeout(()=>status.textContent='',2000)
}
const download=(name:string,text:string,type:string)=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();downloaded();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
let g:CampusGraph,d:Dispatch,map:ReturnType<typeof sandtable>,p:PeriodId='morning',step=1,id='',rings=false,advanced=false,done=false,edit=false,focus:'all'|'morning'|'evening'|'night'='all',curve:number[]=[],notice='',result='',sceneName='',current=0
let mode:'budget'|'goal_seek'='budget',budgetInput=4,targetInput=85,budgetPlan:BudgetPlanResult|null=null,goalPlan:GoalSeekResult|null=null
let demoTimer:number|undefined,demoEnd=0,demoStageIndex=0
let demoSites:string[]|undefined,demoPanel='',baseMorning=0,baseNight=0,demoCompareKey='',demoCompareText=''
const sites=()=>demoSites??(step===1?d.base:d.sites)
let wet=false,facility:CampusAedFacilityType|''='',demoInventory=true,demoCount=0,editTip='',restoringDemo=false,webglFallback=false
const facilityNames={indoor_public:'教学室内',indoor_24h_staffed:'宿管站 24h',outdoor_24h_pillar:'室外恒温柱'} as const
const facilityTypes=Object.keys(facilityNames) as CampusAedFacilityType[]
const periodNames=['早八上课','午晚就餐','傍晚运动','深夜 23:00']
const gapMessage='此处开源地图缺小路数据，未强行连线'
function hasRoadGap(key:string){
 const b=g.buildings.find(b=>b.id===key)
 if(!b)return false
 const gap=(node:string)=>g.nodes.get(node)?.connectivityStatus==='osm_data_gap'
 return gap(b.groundAccessNodeId)||gap(b.portalNodeId)||g.edges.some(e=>e.src===b.portalNodeId&&gap(e.dst))
}
const name=(key:string)=>g.candidates.find(c=>c.nodeId===key)?.label.replace('1F','一楼')||'无可用站点'
const front=()=>d.selectableBuildings()
const weatherLabel=()=>wet?'雨雪湿滑':'晴天'
const count=(keys:string[],period=p)=>d.retrievableBuildingCount(period,keys)
function examples(){return front().map(b=>{const r=d.row(b.id,p,d.base),s=map.straight(b.id,d.base),steep=Math.max(0,...r.segments.map(v=>Math.abs(v.grade))),crowd=r.segments.some(v=>v.crowded);return {b,r,s,score:(s.reason?40:0)+(crowd?8:0)+Math.min(10,steep*100)+(r.seconds>240?15:0)-s.distance/160}}).filter(v=>Number.isFinite(v.r.seconds)&&v.r.seconds>240).sort((a,b)=>b.score-a.score)}
const btn=(key:string,label:string,on=false)=>`<button data-do="${esc(key)}" class="${on?'on':''}">${label}</button>`
const selector=()=>`<select aria-label="选择楼宇" id="building"><option value="">选择楼宇查看路线</option>${front().map(b=>`<option value="${esc(b.id)}" ${id===b.id?'selected':''}>${esc(b.name)}</option>`).join('')}</select>`
const FOCUS_LABEL={all:'全天均衡',morning:'早八教学区',evening:'傍晚操场',night:'深夜宿舍'} as const
const focusPlan=():PlanFocus=>focus==='all'?'all_day':focus==='morning'?'morning_rush':focus==='evening'?'evening_sport':'late_night'
function previewBuilding(){
 const reachable=front().filter(b=>Number.isFinite(d.row(b.id,'morning').seconds)&&Number.isFinite(d.row(b.id,'night').seconds))
 const best=reachable.sort((a,b)=>d.row(a.id,'night').seconds-d.row(b.id,'night').seconds)[0]
 return best?.id??examples()[0]?.b.id??front()[0].id
}
function advice(key:string,period:PeriodId){
 const r=d.row(key,period,sites());if(!Number.isFinite(r.seconds))return period==='night'?'当前无可达的 24h 宿管站、岗亭或室外立柱。请拨打 120，按调度员指引施救。':'道路不通或取机点关闭。请拨打 120，听从调度员指引，不要盲目离开。'
 const path=r.path,site=g.candidates.find(c=>c.nodeId===r.site)!
 const legs:{direction:string;meters:number}[]=[]
 let length=0
 for(let i=1;i<path.length;i++){
  const a=path[i-1],b=path[i],dx=b.x-a.x,dy=b.y-a.y
  const meters=Math.hypot(dx,dy,b.z-a.z);length+=meters
  if(a.layer!=='outdoor'||b.layer!=='outdoor'||meters<1)continue
  const direction=['东','东北','北','西北','西','西南','南','东南'][(Math.round(Math.atan2(dy,dx)*4/Math.PI)+8)%8]
  const last=legs.at(-1)
  if(last?.direction===direction)last.meters+=meters;else legs.push({direction,meters})
 }
 const floor=path[0]?.floor??1
 const start=floor>1?`从 ${floor} 楼走楼梯下一楼`:'从一楼出发'
 const road=legs.map(l=>`向${l.direction}约 ${Math.round(l.meters)} 米`).join('，')
 const exit=path.some(n=>n.layer==='outdoor')?'，从出入口出楼':''
 return `${start}${exit}${road?'，沿路'+road:''}，到${name(r.site)}（${facilityNames[site.facilityType]}）取机，按原路返回。单程约 ${Math.round(length)} 米，预计往返 ${time(r.seconds)}。${r.seconds>240?'超过四分钟，请同步求援。':''}`
}
function cardText(){
 const target=front().find(b=>b.id===id)??front()[0]
 return [`取机规划稿　 /　${sceneName} · ${weatherLabel()} · ${demoTimer?'演示方案，未核实':done?'拟建方案，未核实':'模拟现状'}`,`# ${target.name} · 本楼黄金四分钟取机指引卡`,'立即拨打 120，安排旁人取机，按调度员指引持续心肺复苏。严禁等电梯！','## 01　白天 · 走楼梯，不等电梯','早八时段最快路线：'+advice(target.id,'morning'),'## 02　22:30 后 · 仅找 24h 点位','深夜最近可取机路线：'+advice(target.id,'night'),'规划稿 · 室内路线与门禁为模拟，张贴前须现场核对点位和通行条件，实走往返路线。'].join('\n\n')
}
function card(){
 const [meta,title,help,day,dayRoute,night,nightRoute,note]=esc(cardText()).split('\n\n')
 return `<article><small>${meta}</small><h2>${title.slice(2)}</h2><b>${help}</b><h4>${day.slice(3)}</h4>${dayRoute}<h4>${night.slice(3)}</h4>${nightRoute}<hr><small class="card-note">${note}</small></article>`
}
function siteAction(key:string){
 if(budgetPlan){const op=budgetPlan.operations.find(o=>o.nodeId===key);return op?.action==='buy'?'新增':op?.action==='relocate'||op?.action==='upgrade'?'迁入':'保留'}
 if(goalPlan){const item=goalPlan.phase2Procurement.find(i=>i.nodeId===key);if(item)return item.action==='buy'?'新增':'升级';return goalPlan.phase1Relocations.find(o=>o.nodeId===key)?.action==='keep'?'保留':'迁入'}
 return d.base.includes(key)?'保留':'迁入'
}
function relocatedOut(){
 if(budgetPlan)return [...new Set(budgetPlan.operations.filter(o=>(o.action==='relocate'||o.action==='upgrade')&&o.fromNodeId).map(o=>name(o.fromNodeId!)))]
 if(goalPlan){
  const froms=[...goalPlan.phase1Relocations,...goalPlan.phase2Procurement].filter(o=>(o.action==='relocate'||o.action==='upgrade')&&o.fromNodeId).map(o=>name(o.fromNodeId!))
  return [...new Set(froms)]
 }
 return d.base.filter(k=>!d.sites.includes(k)).map(name)
}
const people=(v:number)=>v.toLocaleString('en-US')
const signedPeople=(v:number)=>`${v>=0?'+':'-'}${people(Math.abs(v))}`
const populationNote=()=>`模型估算，${d.getDataCaliber().peoplePerDot} 人粒度 · 非救活率`
const dataNote=()=>`${current===0?'长清校区采用 OSM 路网与离线高程':current===4?'路网来自本地导入地图':'路网为预设场景'}。室内路线和门禁按参数模拟；假设 ${people(d.getDataCaliber().totalActivePeople)} 人，按面积、用途及时段分配，不是实时人流。${demoInventory?`${demoCount} 台为示范台账`:'台账已手动调整'}。`
const planNote='按当前候选点和假设价格启发式求解，未证明台数最少或预算最低。'
function onLive(v:LivePlacementEvaluation){
 if(!demoSites&&sites()===d.base){
  if(p==='morning')baseMorning=v.coveredPeople
  baseNight=v.lateNightCoveredPeople
 }
 const label=demoTimer?'演示试摆':step!==1&&done?'改造方案':$('#pins .dragging')?'移机预览':demoInventory?'示范现状':'当前台账'
 $('#inventory-state').textContent=`${sites().length} 台 · ${label}`
 $('#coverage-period').textContent=`${periodNames[CAMPUS_PERIODS.findIndex(t=>t.id===p)]} · 四分钟往返取机`
 $('#coverage-note').textContent=populationNote()
 $('#coverage-hud').style.setProperty('--coverage',String(v.coveredPeoplePct/100))
 for(const [key,value] of [['covered-people',people(v.coveredPeople)],['total-people',people(v.totalActivePeople)],['people-pct',`${Math.round(v.coveredPeoplePct)}%`],['night-people',people(v.lateNightCoveredPeople)]]){
  const node=$('#'+key)
  if(node.textContent===value)continue
  node.textContent=value
  node.getAnimations().forEach(a=>a.cancel())
  if(!reducedMotion.matches&&!v.focusMetrics)node.animate([{opacity:.6,transform:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:380,easing:'ease-out'})
 }
}
function onMove(from:string,to:string){
 if(step!==1||advanced||demoTimer||!d.base.includes(from)||d.base.includes(to))return
 d.moveExistingAed(from,to)
 demoInventory=false;result=editTip=id='';invalidate();render()
}
function peopleMetrics(plan:BudgetPlanResult|GoalSeekResult){
 const {before,after}=plan
 const moves=(plan.mode==='budget'?plan.operations:plan.phase1Relocations).filter(o=>o.action==='relocate').length
 const upgrades=plan.mode==='budget'?plan.operations.filter(o=>o.action==='upgrade').length:plan.phase2Procurement.filter(i=>i.action==='upgrade').length
 const nightGain=after.lateNightCoveredPeople-before.lateNightCoveredPeople
 const action=plan.mode==='budget'&&!plan.purchases.length&&!upgrades?`0 元挪动 ${moves} 台`:'实施整套方案'
 const costs=plan.mode==='budget'?plan.operations:plan.phase2Procurement
 const cost=(type:'buy'|'upgrade')=>costs.reduce((sum,o)=>sum+(o.action===type?o.costWan:0),0).toFixed(1)
 const rows=after.byTimeSlot.map((slot,i)=>{
  const prev=before.byTimeSlot[i].coveredPeople,delta=slot.coveredPeople-prev
  return `<tr data-slot="${slot.timeSlot}"><th scope="row">${periodNames[i].slice(0,2)}</th><td>${people(prev)}</td><td><b>${people(slot.coveredPeople)}</b></td><td class="${delta<0?'loss':delta>0?'increase':''}">${signedPeople(delta)}</td><td>${slot.coveredPeoplePct.toFixed(2)}%</td></tr>`
 }).join('')
 return `<div data-role="people-metrics"><b>${action}，深夜${nightGain===0?'覆盖人数不变':`${nightGain>0?'多':'少'}覆盖 ${people(Math.abs(nightGain))} 人`}</b>
 <table class="periods"><caption>四分钟往返取机覆盖人数</caption><thead><tr><th>时段</th><th>现状</th><th>方案</th><th>增减</th><th>方案占比</th></tr></thead><tbody>${rows}</tbody></table>
 <small>${populationNote()}</small></div>
 <p>综合风险加权覆盖率 ${before.compositeCoveragePct.toFixed(2)}% → ${after.compositeCoveragePct.toFixed(2)}%<br><small>综合值不代表各时段人口覆盖率。${planNote}</small></p>
 <div class="costs">移机 0 元 · 立柱升级 ${cost('upgrade')} 万 · 新购 ${cost('buy')} 万</div>
 <small>${periodNames[CAMPUS_PERIODS.findIndex(t=>t.id===after.currentPeriodId)]} · ${BUILDING_COVERAGE_CALIBERS.floorReachable.label} ${before.coveredBuildings}/${before.totalBuildings} → ${after.coveredBuildings}/${after.totalBuildings}（任一楼层落点 ≤240 秒，非整栋可取回）</small>`
}
function planHeadline(){
 if(!done)return '现状评估，尚未生成改造方案。'
 if(budgetPlan){
  const rel=budgetPlan.operations.filter(o=>o.action==='relocate').length
  const up=budgetPlan.operations.filter(o=>o.action==='upgrade').length
  const buy=budgetPlan.purchases.length
  return `按预算方案（总预算 ${budgetPlan.budgetWan.toFixed(1)} 万元）：总台数 ${budgetPlan.totalDevices} 台，零元挪机 ${rel} 台${up?`，升级室外立柱 ${up} 台`:''}，新购 ${buy} 台，合计花费 ${budgetPlan.spendWan.toFixed(1)} 万元，结余 ${budgetPlan.remainingWan.toFixed(1)} 万元。优先目标：${FOCUS_LABEL[focus]}`
 }
 if(goalPlan)return `按目标反推（综合风险加权覆盖率目标 ${goalPlan.targetCoveragePct}%）：总台数 ${goalPlan.totalDevices} 台，总预算 ${goalPlan.totalBudgetWan.toFixed(1)} 万元，达成 ${goalPlan.achievedCoveragePct.toFixed(2)}%。优先目标：${FOCUS_LABEL[focus]}`
 return '已完成布点优化。'
}
const FIELD_SURVEY_BACKGROUND='校医院公开材料称学校已配备 9 套 AED、覆盖教学楼与体育馆等关键区域，但未单列长清校区校医院或体育馆各自台数；系统默认以 4 台示范台账推演，支持点地图录入真实台账。'
function fieldValidationRows(){
 return FIELD_VALIDATION_RECORDS.map(r=>({...r,absError:Math.abs(r.measuredSec-r.predictedSec)}))
}
function fieldValidationAverageAbsError(){
 const rows=fieldValidationRows()
 if(!rows.length)return 0
 return rows.reduce((sum,r)=>sum+r.absError,0)/rows.length
}
function fieldValidationAverageErrorPct(){
 const rows=fieldValidationRows()
 if(!rows.length)return 0
 return rows.reduce((sum,r)=>sum+(r.absError/Math.max(1e-6,Math.abs(r.measuredSec)))*100,0)/rows.length
}
function fieldValidationObservationText(){
 const o=FIELD_EXTRA_OBSERVATIONS[0]
 return o?`${o.label}，实测课间 ${o.regularMeasuredSec.toFixed(2)} 秒、早八 ${o.morningMeasuredSec.toFixed(2)} 秒，早八已超出 240 秒黄金窗口，用于说明绕围墙带来的超时。`:''
}
function fieldValidationObservationHtml(){
 const text=fieldValidationObservationText()
 return text?`<div class="field-validation-observation"><small><b>额外观察：</b>${esc(text)}</small></div>`:''
}
function fieldValidationBackground(){
 return `<div class="field-validation-background"><small>调研背景：${esc(FIELD_SURVEY_BACKGROUND)}</small></div>`
}
function fieldValidationHtml(){
 if(current!==0)return ''
 const rows=fieldValidationRows()
 if(!rows.length)return `<h4>实地秒表复核</h4><div class="field-validation-empty"><small>暂无实地秒表记录，现场复核后自动生成对照表。</small></div>${fieldValidationObservationHtml()}${fieldValidationBackground()}`
 const avg=fieldValidationAverageErrorPct(),mae=fieldValidationAverageAbsError()
 return `<h4>实地秒表复核</h4><table class="field-validation" style="width:100%;font-size:11px"><thead><tr><th>路线</th><th>时段</th><th>实测秒数</th><th>系统预测</th><th>绝对误差</th><th>备注</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(r.routeLabel)}</td><td>${esc(r.timeSlotLabel)}</td><td>${r.measuredSec.toFixed(1)}</td><td>${r.predictedSec.toFixed(1)}</td><td>${r.absError.toFixed(1)}</td><td>${esc(r.note)}</td></tr>`).join('')}</tbody><tfoot><tr><td colspan="4">平均误差</td><td colspan="2">${mae.toFixed(2)} 秒 · ${avg.toFixed(2)}%</td></tr></tfoot></table><div class="field-validation-summary"><small>平均绝对误差 ${mae.toFixed(2)} 秒 · 平均百分比误差 ${avg.toFixed(2)}%</small></div>${fieldValidationObservationHtml()}${fieldValidationBackground()}`
}
function fieldValidationReport(){
 if(current!==0)return ''
 const rows=fieldValidationRows()
 const observation=fieldValidationObservationText()
 if(!rows.length)return `\n\n## 实地秒表复核对照\n\n调研背景：${FIELD_SURVEY_BACKGROUND}${observation?`\n\n额外观察：${observation}`:''}`
 const avg=fieldValidationAverageErrorPct(),mae=fieldValidationAverageAbsError()
 return `\n\n## 实地秒表复核对照\n\n调研背景：${FIELD_SURVEY_BACKGROUND}\n\n| 路线 | 时段 | 实测秒数 | 系统预测 | 绝对误差 | 备注 |\n|---|---|---:|---:|---:|---|\n${rows.map(r=>`| ${r.routeLabel} | ${r.timeSlotLabel} | ${r.measuredSec.toFixed(1)} | ${r.predictedSec.toFixed(1)} | ${r.absError.toFixed(1)} | ${r.note} |`).join('\n')}\n| 平均误差 | — | — | — | ${mae.toFixed(2)} 秒 | 平均 ${avg.toFixed(2)}% |\n\n平均绝对误差：${mae.toFixed(2)} 秒；平均百分比误差：${avg.toFixed(2)}%。${observation?`\n\n额外观察：${observation}`:''}`
}
function report(){
 const caliber=d.getDataCaliber()
 const plan=budgetPlan??goalPlan
 const peopleTable=done&&plan?`\n\n综合风险加权覆盖率 ${plan.before.compositeCoveragePct.toFixed(2)}% → ${plan.after.compositeCoveragePct.toFixed(2)}%，不代表各时段人口覆盖率。${planNote}\n\n| 四分钟取机覆盖 | 改造前 | 改造后 | 增减 |\n|---|---:|---:|---:|\n| 覆盖人数（主口径时段） | ${plan.before.coveredPeople.toLocaleString('en-US')} 人 | ${plan.after.coveredPeople.toLocaleString('en-US')} 人 | ${signedPeople(plan.after.coveredPeople-plan.before.coveredPeople)} 人 |\n| ${BUILDING_COVERAGE_CALIBERS.floorReachable.label} | ${plan.before.coveredBuildings}/${plan.before.totalBuildings} | ${plan.after.coveredBuildings}/${plan.after.totalBuildings} | ${signedPeople(plan.after.coveredBuildings-plan.before.coveredBuildings)} 栋 |\n| 深夜覆盖人数（22:30 后） | ${plan.before.lateNightCoveredPeople.toLocaleString('en-US')} 人 | ${plan.after.lateNightCoveredPeople.toLocaleString('en-US')} 人 | ${signedPeople(plan.after.lateNightCoveredPeople-plan.before.lateNightCoveredPeople)} 人 |`:''
 return `# ${sceneName} · 校园 AED 布点改造建议单\n\n${planHeadline()}\n\n${dataNote()}${populationNote()}。${peopleTable}${plan?`\n\n| 时段 | 现状人数 | 方案人数 | 方案人口覆盖率 |\n|---|---:|---:|---:|\n${plan.after.byTimeSlot.map((row,i)=>`| ${periodNames[i]} | ${people(plan.before.byTimeSlot[i].coveredPeople)} | ${people(row.coveredPeople)} | ${row.coveredPeoplePct.toFixed(2)}% |`).join('\n')}`:''}\n\n数据口径（唯一主口径）：${caliber.label}；每 ${caliber.peoplePerDot} 人 = 1 颗光点（每时段 ${caliber.dotsPerSlot} 颗）；${caliber.note}。全量原始底图仅作内核校验，不与主口径混用。\n\n| 时段 | 现状四分钟内可取回楼数 | 方案四分钟内可取回楼数 | 现役楼宇数 |\n|---|---:|---:|---:|\n${CAMPUS_PERIODS.map(t=>`| ${t.hours} | ${count(d.base,t.id)} | ${count(d.sites,t.id)} | ${front().length} |`).join('\n')}\n\n> 楼栋口径说明：“${BUILDING_COVERAGE_CALIBERS.anchorRetrievable.label}”按完整往返物理模拟，≥3 层楼从 2 楼中点、≤2 层楼从大厅出发，取机+返回+贴片 ≤240 秒才计入；“${BUILDING_COVERAGE_CALIBERS.floorReachable.label}”按可达预计算表统计任一楼层落点 ≤240 秒，数值通常更宽，两套口径不可直接互减。\n\n## 点位清单\n\n${d.sites.map((key,i)=>`${i+1}. ${siteAction(key)}：${name(key)}（${g.nodes.get(key)!.lon.toFixed(6)}, ${g.nodes.get(key)!.lat.toFixed(6)}）`).join('\n')}\n\n迁出：${relocatedOut().join('、')||'无'}。\n\n${planActions()}${fieldValidationReport()}\n\n天气：${weatherLabel()}。${notice}\n\n以上为模拟点位与估算。立项前请核验资产、门禁、实际步行路线、室外恒温柜供电与维护责任人。未连通楼宇不计为达标。`}
function planActions(){
 const phase1Ops:FacilityOperation[]=budgetPlan?budgetPlan.operations.filter(o=>o.costWan===0):goalPlan?goalPlan.phase1Relocations:[]
 const phase2Ops:FacilityOperation[]=budgetPlan?budgetPlan.operations.filter(o=>o.costWan>0):goalPlan?goalPlan.phase2Procurement.map(i=>({action:i.action,fromNodeId:i.fromNodeId,nodeId:i.nodeId,label:i.label,facilityType:i.facilityType,facilityTypeLabel:i.facilityTypeLabel,costWan:i.costWan,coords:i.coords})):[]
 const facilities=facilityTypes.map(t=>{
  const count=g.candidates.filter(c=>d.sites.includes(c.nodeId)&&c.facilityType===t).length
  const bought=phase2Ops.filter(o=>o.action==='buy'&&o.facilityType===t)
  const upgrades=phase2Ops.filter(o=>o.action==='upgrade'&&o.facilityType===t)
  const buyCost=bought.reduce((sum,o)=>sum+o.costWan,0)
  const upgradeCost=upgrades.reduce((sum,o)=>sum+o.costWan,0)
  return `- ${facilityNames[t]}：共 ${count} 台，新购 ${bought.length} 台（单价 ${FACILITY_COST_WAN[t]} 万元，小计 ${buyCost.toFixed(1)} 万元）${upgrades.length?`，升级 ${upgrades.length} 台（升级费 ${upgradeCost.toFixed(1)} 万元）`:''}`
 })
 const lines=['## 三类设施明细',...facilities]
 if(!done)return [...lines,'总预算及分期计划：尚未制定。'].join('\n')
 if(goalPlan)lines.push(goalPlan.achievable?'目标已达到':'本次未找到达标方案')
 const first=phase1Ops
 const second=goalPlan?goalPlan.phase2Procurement.map(procurementLine):phase2Ops.map((o,i)=>operationLine(o,`第 ${i+1} 批 · `))
 const phase1Cost=Number(first.reduce((sum,o)=>sum+o.costWan,0).toFixed(2))
 const phase2Cost=Number(phase2Ops.reduce((sum,o)=>sum+o.costWan,0).toFixed(2))
 const total=Number((phase1Cost+phase2Cost).toFixed(2))
 lines.push('','## 一期 · 保留与零元挪机',...first.map(o=>operationLine(o,'- ')))
 if(!first.length)lines.push('无需调整现有设备。')
 lines.push(`一期费用合计：${phase1Cost.toFixed(1)} 万元`)
 lines.push('','## 二期 · 分批采购',...second.map(s=>`- ${s}`))
 if(!second.length)lines.push('无需采购或升级。')
 lines.push(`二期费用合计：${phase2Cost.toFixed(1)} 万元`)
 const totalLine=budgetPlan?`方案总费用：${total.toFixed(1)} 万元（一期 ${phase1Cost.toFixed(1)} + 二期 ${phase2Cost.toFixed(1)}；预算上限 ${budgetPlan.budgetWan.toFixed(1)} 万元，结余 ${budgetPlan.remainingWan.toFixed(1)} 万元）`:`总预算：${total.toFixed(1)} 万元（一期 ${phase1Cost.toFixed(1)} + 二期 ${phase2Cost.toFixed(1)}）`
 lines.push(totalLine)
 return lines.join('\n')
}
function drawer(){const r=d.row(id||g.buildings[0].id,p,sites()),values=d.curve(focus);return `<div class="row"><h2>计算依据与高级验证</h2>${btn('close','关闭')}</div><p>physicsV2 · ${esc(g.buildings.find(b=>b.id===id)?.name||g.buildings[0].name)}<br>当前 ${time(r.seconds)}　旧口径 ${time(r.legacy)}</p><p>${esc(r.detail)}</p><h4>保留现有 · K = 1…10 新购收益</h4><div class="curve">${values.map((v,i)=>`<div title="${v.toFixed(2)}%"><small>${v.toFixed(0)}</small><i style="height:${v}px"></i>${i+1}</div>`).join('')}</div><p>柱高为加权覆盖率（%）。楼栋达标以往返及准备合计不超过 240 秒为准。${current===0?'地形来自离线 DEM，坡度与人流为模型估算。':''}</p>${btn('stress','随机倒地压测 500 次')}<p>${result}</p><h4>临时封路</h4><input id="road" placeholder="例如：封闭齐鲁工业大学图书馆附近道路"><div class="row">${btn('block','应用封路')}${btn('reset','恢复通行')}</div><p>${esc(notice)}</p>${fieldValidationHtml()}`}
function inventoryPanel(){
 const inv=d.getExistingInventory()
 const choices=g.candidates.filter(c=>!d.base.includes(c.nodeId)&&(!facility||c.facilityType===facility))
 return `<div data-role="inventory"><h4>编辑现有 AED（${inv.length} 台）</h4>
 <p>点地图的 ＋ 或候选楼宇添加，点已有 AED 移除。深夜四分钟内可取回：${d.getKpi('night').reachableCount} 栋。</p>
 <label>设施类型<select id="facility"><option value="">全部可选点位</option>${facilityTypes.map(t=>`<option value="${t}" ${facility===t?'selected':''}>${facilityNames[t]}</option>`).join('')}</select></label>
 <select id="aed-node" aria-label="选择新增AED点位">${choices.map(c=>`<option value="${esc(c.nodeId)}">${facilityNames[c.facilityType]} · ${esc(name(c.nodeId))}</option>`).join('')||'<option value="">没有更多同类点位</option>'}</select>
 <div class="pair">${choices.length?btn('add-aed','加入现有台账'):''}${btn('reset-aed','恢复示范 '+demoCount+' 台')}</div>
 ${inv.map(item=>`<div class="row" data-node="${esc(item.nodeId)}"><span>${facilityNames[item.facilityType]} · ${esc(name(item.nodeId))}</span>${btn('rm:'+item.nodeId,'移除')}</div>`).join('')}</div>`
}
function operationLine(o:FacilityOperation,prefix=''){
 const action=facilityActionLabel(o.action,o.facilityType,o.costWan)
 const from=(o.action==='relocate'||o.action==='upgrade')&&o.fromNodeId?`${name(o.fromNodeId)} → `:''
 return `${prefix}${action} · ${facilityNames[o.facilityType]}：${from}${name(o.nodeId)}`
}
function procurementLine(item:GoalSeekResult['phase2Procurement'][number]){
 const where=item.action==='upgrade'&&item.fromNodeId?`（${name(item.fromNodeId)} → ${name(item.nodeId)}）`:` · ${name(item.nodeId)}`
 return `第 ${item.batch} 批 · ${item.actionLabel}${where} · ${item.costWan.toFixed(1)} 万元 · 累计 ${item.cumulativeWan.toFixed(1)} 万元`
}
function budgetResultHtml(plan:BudgetPlanResult){
 const rel=plan.operations.filter(o=>o.action==='relocate').length
 const up=plan.operations.filter(o=>o.action==='upgrade').length
 const buy=plan.operations.filter(o=>o.action==='buy').length
 return `<div id="plan-result" data-mode="budget"><hr>${peopleMetrics(plan)}
 <p>预算 ${plan.budgetWan.toFixed(1)} 万元：零元挪机 ${rel} 台${up?`，升级室外立柱 ${up} 台`:''}，新购 ${buy} 台</p><p>合计花费 <b data-role="spend">${plan.spendWan.toFixed(1)}</b> 万元 · 结余 <b data-role="remaining">${plan.remainingWan.toFixed(1)}</b> 万元</p><h4>操作清单</h4><small data-role="budget-counts">零元挪机 ${rel} 台${up?` · 升级室外立柱 ${up} 台`:''} · 新购 ${buy} 台</small><ul data-role="operations">${plan.operations.map(o=>`<li data-action="${o.action}" data-cost="${o.costWan}">${btn('fly:'+o.nodeId,esc(operationLine(o)))}</li>`).join('')}</ul><p>方案总台数 ${plan.totalDevices} 台（预算上限 ${plan.budgetWan.toFixed(1)} 万元）。</p></div>`
}
function goalResultHtml(plan:GoalSeekResult){
 const p2Total=plan.phase2Procurement.reduce((sum,item)=>sum+item.costWan,0)
 const staffed=plan.phase1Relocations.filter(o=>o.action==='relocate'&&o.facilityType==='indoor_24h_staffed')
 const p1Hint=staffed.length?`先挪宿管站 ${staffed.length} 台`:plan.phase1Relocations.length?`保留/同档调整 ${plan.phase1Relocations.length} 台`:'无 0 元同档迁移，现有设备全部进入二期升级'
 const first=plan.phase1Relocations.map(o=>`<li data-action="${o.action}" data-cost="${o.costWan}">${btn('fly:'+o.nodeId,esc(operationLine(o)))}</li>`).join('')
 const second=plan.phase2Procurement.map(item=>`<li data-batch="${item.batch}" data-action="${item.action}" data-cost="${item.costWan}">${btn('fly:'+item.nodeId,esc(procurementLine(item)))}</li>`).join('')
 return `<div id="plan-result" data-mode="goal_seek"><hr><h4>${plan.achievable?'当前方案达到综合加权目标':'本次未找到达标方案'}</h4>
 <p>总台数 <b data-role="total-devices">${plan.totalDevices}</b> 台 · 总预算 <b data-role="total-budget">${plan.totalBudgetWan.toFixed(1)}</b> 万元 · 达成 <b data-role="achieved">${plan.achievedCoveragePct.toFixed(2)}</b>% · 目标 ${plan.targetCoveragePct}%</p>${peopleMetrics(plan)}
 <p>${BUILDING_COVERAGE_CALIBERS.anchorRetrievable.label}：${count(d.base)} → ${count(d.sites)} 栋。点击清单定位。</p><small>口径区分：${BUILDING_COVERAGE_CALIBERS.floorReachable.label}统计任一楼层落点；${BUILDING_COVERAGE_CALIBERS.anchorRetrievable.label}统计 2 楼（低层为大厅）完整往返+贴片，数字更保守，两者不可直接互减。</small>
 <div class="phases"><section><h4>一期 · 0 元挪机（${plan.phase1Relocations.length} 台）</h4><small>${p1Hint}</small><ul data-role="phase1">${first}</ul>${first?'':'无需挪机'}</section>
 <section><h4>二期 · 分批采购与升级（${plan.phase2Procurement.length} 项）</h4><small>按批次核对采购与升级清单</small><ol data-role="phase2">${second}</ol>${second?'':'无需采购或升级'}</section></div>
 <p>二期合计 <b data-role="phase2-total">${p2Total.toFixed(1)}</b> 万元 · 总预算 <b data-role="budget-total">${plan.totalBudgetWan.toFixed(1)}</b> 万元（一期 0.0 + 二期 ${p2Total.toFixed(1)}）</p></div>`
}
function render(move=false){
 document.body.classList.toggle('night',p==='night');$('canvas').dataset.ready='false'
 $('nav').innerHTML=['查盲区','定方案','导出用'].map((t,i)=>btn('s'+(i+1),`<em>${i+1}</em>${t}`,step===i+1&&!advanced)).join('')
 audio.setNight(p==='night')
 const bar=$('#time')
 if(!bar.childElementCount)bar.innerHTML=CAMPUS_PERIODS.map((t,i)=>btn(t.id,periodNames[i])).join('')+btn('weather','<span class="toggle"></span>雨雪天<small></small>')
 const next=bar.querySelector<HTMLElement>(`[data-do="${p}"]`)!
 const previous=bar.querySelector<HTMLElement>('.on:not([data-do="weather"])')
 if(previous!==next){
  previous?.getAnimations({subtree:true}).forEach(a=>a.cancel())
  previous?.classList.remove('on');next.classList.add('on')
  if(previous&&!reducedMotion.matches){
   next.animate([{transform:`translateX(${previous.offsetLeft-next.offsetLeft}px) scaleX(${previous.offsetWidth/next.offsetWidth})`},{transform:'none'}],{pseudoElement:'::after',duration:280,easing:'ease-out'})
  }
 }
 $('#time [data-do="weather"]').classList.toggle('on',wet)
 $('#time small').textContent=weatherLabel()
 const total=front().length;map.refresh(id,p,sites(),step===1&&rings,step===2&&(done||!!demoTimer),move,step===1&&edit&&!advanced,facility,step===1&&!demoTimer&&!advanced)
 const webglNotice=webglFallback?`<div class="webgl-fallback" role="status" data-role="webgl-fallback"><b>三维沙盘暂不可用</b>当前浏览器或设备未启用 WebGL，三维场景与地图标注无法显示；覆盖人数、楼栋统计、方案计算与文字路线仍可正常使用。</div>`:''
 const n=count(sites()),period=CAMPUS_PERIODS.find(t=>t.id===p)!
 const legend=`<small>橙色人点表示四分钟内还覆盖不到的人${id?'。绿线畅通 · 黄线有坡 · 橙线费时 · 红虚线为直线':''}</small>`
 const panel=$('main');let content=''
 const tip=demoTimer?'':edit?editTip:id&&hasRoadGap(id)?gapMessage:''
 if(demoTimer)content=demoPanel
 else if(advanced)content=drawer()
 else if(step===1){
  const demo=examples().slice(0,3),r=id?d.row(id,p,d.base):null,s=id?map.straight(id,d.base):null
  const missing=front().filter(b=>!Number.isFinite(d.row(b.id,p,d.base).seconds)).length
  content=`<small>${period.hours}　/　模拟现状 · ${d.base.length} 台</small><h1>四分钟能取回吗？</h1><p class="guide">先看右上角覆盖人数，切换时段查盲区。<br>点一栋楼，核对往返路线。</p><div class="metric"><strong>${n}</strong> / ${total} 栋能取回</div><div class="row"><span>${total-n-missing} 栋超时</span><span>${missing} 栋无可用路线</span></div>${legend}<details class="basis"><summary>数据来源与口径</summary>${esc(dataNote())} 楼栋按 2 楼或大厅出发、往返及贴片 ≤240 秒统计。${current===0?`秒表复核仅 ${FIELD_VALIDATION_RECORDS.length} 条路线，平均绝对误差 ${fieldValidationAverageAbsError().toFixed(2)} 秒；另有超时观察，未全校校准。`:''}</details>${p==='night'?'<p>22:30 起普通室内点位关闭，需找 24h 宿管站、岗亭或室外立柱。</p>':''}<hr>${btn('ring',`<span class="toggle"></span>对比直线 180 米画圈`,rings)}${edit?'':selector()}<div class="pair">${btn('edit',`<span class="toggle"></span>${edit?'完成编辑':'+ 新增一台'}`,edit)}${edit?'':btn('reset-aed',`恢复示范 ${demoCount} 台`)}</div><p>${demoInventory?`当前为示范 ${demoCount} 台`:`已登记 ${d.base.length} 台`}。拖动 AED 预览人数，松开确认移机。${edit?'可点已有设备移除。':''}</p>${edit?inventoryPanel():''}`
  if(r&&s){const max=Math.max(0,...r.segments.map(e=>Math.abs(e.grade)));content+=`<div class="detail"><b>往返 ${time(r.seconds)}</b><p>${Number.isFinite(r.seconds)?`${r.seconds>240?'超时 '+time(r.seconds-240):'四分钟内能取回'} · ${esc(name(r.site))}`:'无法到达开放的取机点。'}</p>${s.reason?`直线穿不过${s.reason}。`:''}${r.segments.some(e=>e.crowded)?'沿途人流拥挤。':''}${max>.025?`最大坡度 ${(max*100).toFixed(1)}%。`:''}<p>深夜：${time(d.row(id,'night',d.base).seconds)}</p></div>${btn('back','返回全校')}`}
  else if(!edit)content+=`<h4>典型盲区</h4>${demo.map(({b,s,r})=>btn('b:'+b.id,`<span>${esc(b.name)} <small>${s.reason?'绕过'+s.reason:''}</small></span> <b>${time(r.seconds)}　›</b>`)).join('')||'<p>暂无可达但超时的楼宇。</p>'}`
  content+=`<button class="primary" data-do="s2">制定改造方案　→</button>`
 }else if(step===2){
  const isBudget=mode==='budget'
  const solved=isBudget?budgetPlan:goalPlan
  content=`<small>现有 ${d.base.length} 台　/　改造方案</small><h1>设备怎么摆？</h1><div class="pair">${btn('mode-budget','按手头预算算',isBudget)}${btn('mode-goal','按目标反推',!isBudget)}</div>`
  content+=`<p>估算价格：同档挪宿管站 0 元 · 升级室外立柱 +1.4 万 · 新购 1.8 / 3.2 万</p>`
  if(isBudget)content+=`<label>预算（万元）<input id="budget" type="number" min="0" step="0.1" value="${budgetInput}"></label><div class="pair capsules">${[0,4,8,12].map(v=>btn('budget:'+v,v?`${v} 万`:'0 元只挪机',budgetInput===v)).join('')}</div>`
  else content+=`<label>综合风险加权覆盖率（%）<input id="target" type="number" min="1" max="100" step="1" value="${targetInput}"></label><div class="pair">${[75,85,90].map(v=>btn('t:'+v,`${v}%`,targetInput===v)).join('')}</div><p>综合目标不代表每个时段的人口覆盖率。先看四时段人数，再核对迁移和采购清单。</p>`
  content+=`<h4>优先照顾</h4><div class="pair">${['全天均衡','早八教学区','傍晚操场','深夜宿舍'].map((s,i)=>btn('f'+i,s,['all','morning','evening','night'][i]===focus)).join('')}</div><button class="primary" data-do="solve">${solved?'重新计算':'生成方案'}</button>`
  if(solved)content+=isBudget?budgetResultHtml(budgetPlan!):goalResultHtml(goalPlan!)
 }else content=`<h2>后勤立项 · 布点建议单</h2><div class="pair">${btn('md','建议单文本 ↓')}${btn('report-png','建议单图片 ↓')}</div><p>${done?`改造后当前时段四分钟内可取回 ${n} 栋。${esc(planHeadline())}`:'当前为模拟现状，尚未优化。'}</p>${selector()}${card()}<div class="pair">${btn('card-md','取机卡文本 ↓')}${btn('card-png','取机卡图片 ↓')}</div><div class="pair">${btn('html','下载取机卡 ↓')}${btn('print','打印本卡')}</div>`
 panel.innerHTML=webglNotice+(!advanced&&tip?`<div class="detail" role="status">${esc(tip)}</div>`:'')+content;panel.classList.toggle('paper',step===3&&!advanced)
 if(tip&&!advanced)panel.scrollTop=0
 if($('#facility'))$('#facility').onchange=e=>{facility=(e.target as HTMLSelectElement).value as typeof facility;editTip='';render()}
 if($('#building'))$('#building').onchange=e=>{stopDemo();choose((e.target as HTMLSelectElement).value||(step===3?previewBuilding():''))}
}
function choose(key:string){
 if(key&&step===1&&key!==id)audio.play('building')
 id=key;render(true)
 if(key&&step===1&&!advanced)$('main .detail')?.scrollIntoView({block:'nearest'})
}
function selectBuilding(key:string){
 if(demoTimer)return stopDemo()
 if(restoringDemo)return
 if(!edit||advanced)return choose(key)
 const candidates=g.candidates.filter(c=>c.buildingId===key)
 const match=candidates.find(c=>d.base.includes(c.nodeId))??candidates.find(c=>!facility||facility===c.facilityType)
 if(match)return selectAed(match.nodeId)
 editTip=hasRoadGap(key)?gapMessage:'这栋楼没有匹配的候选点，请选择地图上的 ＋ 或切换设施类型。'
 render()
}
function selectAed(key:string){
 if(demoTimer)return stopDemo()
 if(edit&&!advanced){
  const c=g.candidates.find(c=>c.nodeId===key)!
  if(d.base.includes(key))d.removeExistingAed(key);else d.addExistingAed(key,c.facilityType)
  editTip=(c.buildingId&&hasRoadGap(c.buildingId))||g.nodes.get(key)?.connectivityStatus==='osm_data_gap'?gapMessage:''
  demoInventory=false;result='';invalidate();render();return
 }
 return map.flyToSite(key)
}
function solvePlan(){
 const plan=mode==='budget'?d.planByBudget(budgetInput,focusPlan()):d.planByGoalSeek(targetInput,focusPlan())
 budgetPlan=plan.mode==='budget'?plan:null;goalPlan=plan.mode==='goal_seek'?plan:null;done=true
 const ops=plan.mode==='budget'?plan.operations:[...plan.phase1Relocations,...plan.phase2Procurement]
 d.sites=[...new Set(ops.map(o=>o.nodeId))]
 audio.play(plan.mode==='goal_seek'&&!plan.achievable?'invalid':'plan')
}
function invalidate(){done=false;curve=[];budgetPlan=null;goalPlan=null;d.sites=[...d.base]}
function demoComparison(keys:string[]){
 const key=keys.join('|')
 if(demoCompareKey===key)return demoCompareText
 const morningAfter=d.evaluateLivePlacement(keys,-1,null,{periodId:'morning'}).coveredPeople
 const nightAfter=d.evaluateLivePlacement(keys,-1,null,{periodId:'night'}).coveredPeople
 demoCompareKey=key
 demoCompareText=`早八覆盖 ${people(baseMorning)} → ${people(morningAfter)} 人；深夜覆盖 ${people(baseNight)} → ${people(nightAfter)} 人（${signedPeople(nightAfter-baseNight)} 人）`
 return demoCompareText
}
const DEMO_FOCUS='按人数优化，而非按栋数画圈'
function demoStageFn(i:number){
 const keys=demoSites!
 step=i<3?1:i<5?2:3;p=i<2?'morning':'night';rings=i===0
 let site='',title='',text=''
 if(i===0){
  title='圈内都能在四分钟内取回 AED 吗？'
  text=`<b>${DEMO_FOCUS}</b>。现状早八覆盖 ${people(baseMorning)} 人、深夜 ${people(baseNight)} 人；冰蓝圆只看直线距离，沿真实道路跑还要绕墙、上下楼，橙色人点就在四分钟覆盖范围之外。`
 }else if(i===1){
  const teaching=g.candidates.filter(c=>c.category==='teaching'&&!keys.includes(c.nodeId))
  const ranked=teaching.map(c=>({key:c.nodeId,metrics:d.evaluateLivePlacement(keys,0,c.nodeId,{periodId:p}).focusMetrics}))
  ranked.sort((a,b)=>(b.metrics?.overlapPct??0)-(a.metrics?.overlapPct??0))
  const best=ranked[0]
  site=best?.key??keys[0]
  if(site)keys[0]=site
  title='教学区 · 看看重复覆盖'
  text=best?.metrics?`试放在${esc(name(site))}，覆盖的人中有 ${best.metrics.overlapPct.toFixed(0)}% 已有其他设备可用。这台只多覆盖 ${people(best.metrics.netAddedPeople)} 人。`:'同一人能取到多台设备，也只算一次。'
 }else if(i===2){
  title='深夜，教学楼锁门了'
  text='22:30 后，普通室内的 AED 取不到了。再看深夜四分钟取机覆盖人数。'
 }else if(i<5){
  const type=i===3?'indoor_24h_staffed':'outdoor_24h_pillar',index=i-3
  const allTargets=[...d.getReachabilityTable('late_night').candidates.values()].filter(c=>c.facilityType===type&&!keys.includes(c.candidateId))
  let targets=allTargets
  if(i===3){
   const staffed=allTargets.filter(c=>/宿管值班室/.test(g.candidates.find(x=>x.nodeId===c.candidateId)?.label??''))
   if(staffed.length)targets=staffed
  }else{
   const sports=allTargets.filter(c=>g.leisureZones.some(z=>z.nearestNodeId===c.candidateId))
   if(sports.length)targets=sports
  }
  const before=d.evaluateLivePlacement(keys,-1,null,{periodId:p}).coveredPeople
  const options=targets.map(c=>({key:c.candidateId,total:d.evaluateLivePlacement(keys,index,c.candidateId,{periodId:p}).coveredPeople}))
  site=options.sort((a,b)=>b.total-a.total)[0]?.key??''
  if(site)keys[Math.min(index,keys.length)]=site
  const after=d.evaluateLivePlacement(keys,-1,null,{periodId:p}).coveredPeople
  title=i===3?'先移到 24 小时宿管站':'再移到室外立柱'
  text=site?`${esc(name(site))} · ${i===3?'0 元同档迁移（室内公共壁挂 1.8 万 → 24h 宿管值班室 1.8 万）':'花少量预算升级/补齐操场室外恒温立柱（升级 +1.4 万 / 新购 3.2 万）'} · 全天可取。深夜覆盖人数 ${people(before)} → ${people(after)} 人（${signedPeople(after-before)} 人）。`:'当前地图没有更多这类点位，保留原位置。'
 }else if(i===5){
  title='后勤立项 · 布点建议单'
  text=`<b>${DEMO_FOCUS}</b>。${demoComparison(keys)}。<hr>${keys.map((key,j)=>`${j+1}. ${d.base.includes(key)?'保留':j<d.base.length?'迁入':'新增'} · ${esc(name(key))}`).join('<br>')}`
 }else{
  id=front().sort((a,b)=>d.row(a.id,p,keys).seconds-d.row(b.id,p,keys).seconds)[0].id
 }
 demoPanel=i===6?`<small>模拟演示 · 不改变台账</small><h2>${DEMO_FOCUS}</h2><p>${demoComparison(keys)}。</p>${card()}`:`<small>模拟演示 · 不改变台账</small><h2>${title}</h2><p>${text}</p>`
 render(true);$('main').scrollTop=0
 if(site){map.flyToSite(site);map.focusSite(site)}
}
function updateDemoLabel(){
 const el=document.querySelector<HTMLButtonElement>('#demo')
 if(!el)return
 el.classList.toggle('on',!!demoTimer)
 el.textContent=demoTimer?`退出演示 · ${Math.max(1,Math.ceil((demoEnd-Date.now())/1000))} 秒`:'▶ 30 秒演示'
}
let restoreDemo:(()=>void)|undefined
function stopDemo(){
 if(!demoTimer)return
 clearInterval(demoTimer);demoTimer=undefined;demoSites=undefined;demoPanel='';demoCompareKey='';updateDemoLabel()
 restoreDemo?.()
 restoreDemo=undefined
}
function toggleDemo(){
 if(demoTimer)return stopDemo()
 const before={step,p,id,edit,advanced,rings},scroll=$('main').scrollTop
 restoreDemo=()=>{
  ;({step,p,id,edit,advanced,rings}=before)
  render(true);$('main').scrollTop=scroll
 }
 demoSites=[...d.base];advanced=edit=false;id=''
 demoStageIndex=0;demoEnd=Date.now()+30000
 demoTimer=window.setInterval(()=>{
  const remain=demoEnd-Date.now()
  if(remain<=0)return stopDemo()
  const stage=[4500,8000,11500,15500,19500,24000].filter(t=>30000-remain>=t).length
  while(demoStageIndex<stage)demoStageFn(++demoStageIndex)
  updateDemoLabel()
 },250)
 demoStageFn(0);updateDemoLabel()
}
document.addEventListener('click',e=>{
 const b=(e.target as Element).closest('button');if(!b)return;const key=b.dataset.do||b.id
 if(key==='effects'||key==='music'){
  audio.toggle(key);syncSound()
  if(key==='effects')audio.play('tap')
  return
 }
 const isPeriod=CAMPUS_PERIODS.some(t=>t.id===key)
 if(isPeriod)audio.play('period')
 else if(!/^(b:|budget:|t:|solve|mode-goal|md|report-png|card-png|card-md|html)/.test(key))audio.play('tap')
 if(key==='demo')return toggleDemo()
 if(key==='tour-help'){if(demoTimer)stopDemo();return tour.open()}
 if(demoTimer)stopDemo()
 if(key==='home')return map.home();if(key==='plus'||key==='minus')return map.zoomBy(key==='plus'?1.32:.76)
 if(key.startsWith('b:'))return choose(key.slice(2));if(key==='back')return choose('')
 if(/^s[123]$/.test(key)){step=+key[1];advanced=false;edit=false;$('main').scrollTop=0;return choose(step===3?id||previewBuilding():'')}
 if(isPeriod){if(p===key)return;p=key as PeriodId;result='';return render(!!id)}
 if(key==='expert'||key==='close'){advanced=!advanced;edit=false;$('main').scrollTop=0}
 if(key==='ring')rings=!rings
 if(key==='weather'){
  wet=!wet;d.setWeather(wet?'rain_wet':'clear');result=''
  if(done)solvePlan()
  return render()
 }
 if(key.startsWith('fly:'))return map.flyToSite(key.slice(4))
 if(key.startsWith('budget:')){budgetInput=Number(key.slice(7));solvePlan();return choose('')}
 if(key==='edit'){edit=!edit;id=editTip='';facility='';if(edit)map.home()}
 if(key==='add-aed')return selectAed(($('#aed-node') as HTMLSelectElement).value)
 if(key==='reset-aed'){restoringDemo=true;d.resetToDemoInventory();invalidate();demoInventory=true;result=editTip='';edit=false;facility='';restoringDemo=false;return render()}
 if(key.startsWith('rm:'))return selectAed(key.slice(3))
 if(key==='mode-budget'||key==='mode-goal'){
  mode=key==='mode-budget'?'budget':'goal_seek'
  if(mode==='goal_seek')solvePlan();else invalidate()
  return choose('')
 }
 if(key.startsWith('t:')){targetInput=Number(key.slice(2));solvePlan();return choose('')}
 if(['f0','f1','f2','f3'].includes(key)){focus=(['all','morning','evening','night'] as const)[+key[1]];if(done)solvePlan()}
 if(key==='solve'){
  const field=$(mode==='budget'?'#budget':'#target') as HTMLInputElement
  if(!field.reportValidity()||!field.value)return
  if(mode==='budget')budgetInput=field.valueAsNumber;else targetInput=field.valueAsNumber
  b.disabled=true;b.textContent='正在计算四时段覆盖…';b.setAttribute('aria-busy','true')
  field.disabled=true
  // 先让浏览器绘制状态；切换场景或模式后不提交旧任务。
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
   if(!b.isConnected)return
   try{
    solvePlan();choose('');$('#plan-result').scrollIntoView({block:'start'})
   }finally{
    field.disabled=b.disabled=false;b.removeAttribute('aria-busy');b.textContent=done?'重新计算':'生成方案'
   }
  }))
  return
 }
 if(key==='stress')result=`500 次中 ${d.stress(p)} 次达标（当前方案）`
 if(key==='block'||key==='reset'){
  const next=d.close(key==='block'?($('#road') as HTMLInputElement).value:'')
  notice=next
  if(!next.startsWith('未识别')&&!next.startsWith('未匹配')){invalidate();result=''}
 }
 if(key==='md')return download('校园 AED 布点改造建议单.md',report(),'text/markdown;charset=utf-8')
 if(key==='report-png')return documentPng('校园 AED 布点改造建议单.png',report(),downloaded)
 if(key==='card-png')return documentPng('本楼黄金四分钟取机指引卡.png',cardText(),downloaded)
 if(key==='card-md')return download('本楼黄金四分钟取机指引卡.md',cardText(),'text/markdown;charset=utf-8')
 if(key==='html')return download('本楼黄金四分钟取机指引卡.html',`<!doctype html><meta charset="utf-8"><title>取机指引卡</title><style>article{font:20px/1.8 sans-serif;max-width:620px;margin:4vh auto;border:4px solid #186957;padding:36px;color:#163831}h2,h4{color:#08765f}small{font-size:15px}.card-note{display:block;font-size:17px}</style>${card()}`,'text/html')
 if(key==='print')return window.print();render()
})
document.addEventListener('input',e=>{
 const t=e.target as HTMLInputElement
 if(t.id==='budget'||t.id==='target'){
  stopDemo()
  document.querySelectorAll('.capsules button,[data-do^="t:"]').forEach(b=>b.classList.toggle('on',!!t.value&&Number(b.getAttribute('data-do')?.split(':')[1])===Number(t.value)))
  if(done){invalidate();$('#plan-result')?.remove();$('[data-do="solve"]').textContent='生成方案';map.refresh('',p,d.base,false,false,false,false,'',false)}
 }
 if(t.id==='budget'&&Number.isFinite(Number(t.value)))budgetInput=Math.max(0,Number(t.value))
 if(t.id==='target'&&t.valueAsNumber>0&&t.valueAsNumber<=100)targetInput=t.valueAsNumber
})
let webglProbe:boolean|undefined
function webglAvailable(){
 if(webglProbe!==undefined)return webglProbe
 try{
  const probe=document.createElement('canvas')
  webglProbe=!!probe.getContext('webgl2')
 }catch{webglProbe=false}
 return webglProbe
}
function fallbackMap():ReturnType<typeof sandtable>{
 const straight=(id:string,sites:string[])=>{
  const b=g.buildings.find(x=>x.id===id)
  if(!b||!sites.length)return {a:{x:0,y:0},end:{x:0,y:0},hit:{x:0,y:0},nearest:'',distance:0,reason:''}
  const a=b.centroid;let nearest='',distance=Infinity
  for(const key of sites){const n=g.nodes.get(key);if(!n)continue;const d=Math.hypot(n.x-a.x,n.y-a.y);if(d<distance){distance=d;nearest=key}}
  return {a,end:nearest?{x:g.nodes.get(nearest)!.x,y:g.nodes.get(nearest)!.y}:a,hit:a,nearest,distance:Number.isFinite(distance)?distance:0,reason:''}
 }
 return {
  straight,
  refresh(_id:string,p:PeriodId,sites:string[]){
   onLive(d.evaluateLivePlacement(sites,-1,null,{periodId:p}))
   const canvas=$('canvas');canvas.dataset.calls='0';canvas.dataset.ready='true'
   return 0
  },
  home(){},flyToSite(){},focusSite(){},zoomBy(){},dispose(){},
 } as unknown as ReturnType<typeof sandtable>
}
function start(geo:CampusGeoJson,index:number){
 stopDemo()
 const campus=index===0?changqingCampus(raw):null
 if(campus)geo=campus.geojson
 const graph=campus?.graph??buildCampusGraph(geo);if(!graph.buildings.length||!graph.candidates.length||!graph.outdoorConnectivity.nodeCount)throw Error('缺少建筑、道路或取机点')
 const model=new Dispatch(graph);map?.dispose();g=graph;d=model;current=index;sceneName=index===4?'本地地图':menu.options[index].text;menu.selectedIndex=index;baseMorning=0;baseNight=0;demoCompareKey='';demoCompareText=''
 if(webglAvailable()){
  try{map=sandtable(g,geo,index===0,d,selectBuilding,selectAed,onLive,onMove);webglFallback=false}
  catch{map=fallbackMap();webglFallback=true}
 }else{map=fallbackMap();webglFallback=true}
 wet=false;demoInventory=true;demoCount=d.base.length;facility='';editTip=id=notice=result='';advanced=done=rings=edit=false;step=1;p='morning';curve=[];budgetPlan=null;goalPlan=null;mode='budget';render()
}
function preset(i:number):CampusGeoJson{
 const src=presets.presets[i],features:CampusGeoJson['features']=[]
 function addShape(points:number[][],properties:Record<string,unknown>,area=true){const path=points.map(([x,y])=>[116+x/89500,36+y/110540]);features.push({type:'Feature',properties,geometry:{type:area?'Polygon':'LineString',coordinates:area?[path]:path}})}
 function rect(x:number,y:number,w:number,h:number,props:Record<string,unknown>){addShape([[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]],props)}
 const zones=[...new Set(src.nodes.map(n=>i===2?'综合体':n.zone))];for(const [j,z] of zones.entries()){
  const ns=src.nodes.filter(n=>i===2||n.zone===z);if(z==='courtyard')continue
  const xs=ns.map(n=>n.x),ys=ns.map(n=>n.y),x=Math.min(...xs),y=Math.min(...ys)
  rect(x-9,y-9,Math.max(...xs)-x+18,Math.max(...ys)-y+18,z==='playground'?{leisure:'pitch',name:'操场'}:{building:'school',name:i===2?z:i===1?`社区 ${j} 号楼`:'教学楼','building:levels':String(new Set(ns.map(n=>n.z)).size)})
 }
 addShape([[-75,38],[210,38]],{highway:'footway'},false);if(i===0){addShape([[0,34],[155,34]],{barrier:'wall'},false);addShape([[-18,0],[-18,150]],{highway:'footway'},false)}
 return {type:'FeatureCollection',features}
}
menu.onchange=()=>{const i=menu.selectedIndex;if(i===4){menu.selectedIndex=current;file.click()}else start(i?preset(i-1):JSON.parse(raw),i)}
file.onchange=async()=>{try{const geo=JSON.parse(await file.files![0].text());if(geo.type!=='FeatureCollection'||!Array.isArray(geo.features))throw Error();start(geo,4)}catch{alert('地图无法读取，请检查经纬度、建筑轮廓和道路数据。')}finally{file.value=''}}
start(JSON.parse(raw),0)
if(!OnboardingTour.hasSeen())requestAnimationFrame(()=>{if(!tour.isOpen)tour.open()})
