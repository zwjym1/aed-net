import './styles/dispatch.css'
import raw from '../data/campus_qilu_changqing.geojson?raw'
import presets from '../data/aed_net_presets_payload.json'
import {buildCampusGraph,type CampusGeoJson,type CampusGraph} from './kernel/campusGraph'
import {CAMPUS_PERIODS,type PeriodId} from './kernel/spatiotemporalMclp'
import {changqingCampus} from './data/changqingCampus'
import {Dispatch} from './app/dispatchFacade'
import {sandtable} from './render/Sandtable'

const $=(s:string)=>document.querySelector<HTMLElement>(s)!,menu=$('#campus') as HTMLSelectElement,file=$('input') as HTMLInputElement
const esc=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const time=(s:number)=>Number.isFinite(s)?`${Math.floor(Math.ceil(s)/60)}分${String(Math.ceil(s)%60).padStart(2,'0')}秒`:'无可用路线'
const download=(name:string,text:string,type:string)=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
let g:CampusGraph,d:Dispatch,map:ReturnType<typeof sandtable>,p:PeriodId='morning',step=1,id='',rings=false,advanced=false,done=false,add=3,focus:'all'|'evening'|'night'='all',curve:number[]=[],notice='',result='',sceneName='',current=0
const sites=()=>step===1?d.base:d.sites
const name=(key:string)=>g.candidates.find(c=>c.nodeId===key)?.label.replace('24h 室外立柱 · ','室外立柱 · ').replace('1F','一楼')||'无可用站点'
const count=(keys:string[],period=p)=>g.buildings.filter(b=>d.row(b.id,period,keys).seconds<=240).length
function examples(){return g.buildings.map(b=>{const r=d.row(b.id,p,d.base),s=map.straight(b.id,d.base),steep=Math.max(0,...r.segments.map(v=>Math.abs(v.grade))),crowd=r.segments.some(v=>v.crowded);return {b,r,s,score:(s.reason?40:0)+(crowd?8:0)+Math.min(10,steep*100)+(r.seconds>240?15:0)-s.distance/160}}).filter(v=>Number.isFinite(v.r.seconds)&&v.r.seconds>240).sort((a,b)=>b.score-a.score)}
const btn=(key:string,label:string,on=false)=>`<button data-do="${key}" class="${on?'on':''}">${label}</button>`
const selector=()=>`<select aria-label="选择楼宇" id="building"><option value="">选择楼宇查看路线</option>${g.buildings.map(b=>`<option value="${esc(b.id)}" ${id===b.id?'selected':''}>${esc(b.name)}</option>`).join('')}</select>`
function previewBuilding(){
 const reachable=g.buildings.filter(b=>Number.isFinite(d.row(b.id,'morning').seconds)&&Number.isFinite(d.row(b.id,'night').seconds))
 const best=reachable.sort((a,b)=>d.row(a.id,'night').seconds-d.row(b.id,'night').seconds)[0]
 return best?.id??examples()[0]?.b.id??g.buildings[0].id
}
function advice(key:string,period:PeriodId){
 const r=d.row(key,period);if(!Number.isFinite(r.seconds))return period==='night'&&!d.sites.some(k=>g.nodes.get(k)?.layer==='outdoor')?'当前方案未设置室外立柱。请拨打 120，按调度员指引施救。':'道路不通或取机点关闭。请拨打 120，听从调度员指引，不要盲目离开。'
 const path=r.path,first=path.find(n=>n.layer==='outdoor'),last=path.filter(n=>n.layer==='outdoor').at(-1)
 const direction=first&&last?['东','东北','北','西北','西','西南','南','东南'][(Math.round(Math.atan2(last.y-first.y,last.x-first.x)*4/Math.PI)+8)%8]:''
 const length=path.slice(1).reduce((m,n,i)=>m+Math.hypot(n.x-path[i].x,n.y-path[i].y),0)
 return `${direction?`从正门出楼，沿路往${direction}，`:''}到${name(r.site)}取机，按原路返回。单程约 ${Math.round(length)} 米，预计往返 ${time(r.seconds)}。${r.seconds>240?'超过四分钟，请同步求援。':''}`
}
function card(){return `<article><small>急救指引　 /　${esc(sceneName)}</small><h2>${esc(g.buildings.find(b=>b.id===id)!.name)}</h2><b>本楼黄金四分钟取机指引卡</b><h4>01　白天 · 走楼梯，严禁等电梯</h4>${esc(advice(id,'morning'))}<h4>02　22:30 后 · 室内锁门</h4>${esc(advice(id,'night'))}<hr>立即拨打 120，安排旁人取机，按调度员指引持续心肺复苏。<br><small>模拟演练用 · 张贴前须现场核对点位和通行条件</small></article>`}
function report(){return `# ${sceneName} · 校园 AED 布点改造建议单\n\n${done?(add?`保留现有 ${d.base.length} 台，新购 ${add} 台`:'不新增设备，调整现有点位'):'现状评估，尚未生成改造方案'}。${done?'优先目标：'+({all:'全天均衡',evening:'傍晚操场',night:'深夜宿舍'}[focus]):''}\n\n| 时段 | 现状达标楼数 | 方案达标楼数 | 地图总楼数 |\n|---|---:|---:|---:|\n${CAMPUS_PERIODS.map(t=>`| ${t.hours} | ${count(d.base,t.id)} | ${count(d.sites,t.id)} | ${g.buildings.length} |`).join('\n')}\n\n## 点位清单\n\n${d.sites.map((key,i)=>`${i+1}. ${d.base.includes(key)?'保留':add?'新增':'迁入'}：${name(key)}（${g.nodes.get(key)!.lon.toFixed(6)}, ${g.nodes.get(key)!.lat.toFixed(6)}）`).join('\n')}\n\n迁出：${d.base.filter(k=>!d.sites.includes(k)).map(name).join('、')||'无'}。\n\n${hint()}\n\n${notice}\n\n以上为模拟点位与估算。立项前请核验资产、门禁、实际步行路线、室外恒温柜供电与维护责任人。地图含周边建筑，未连通楼宇不计为达标。`}
function hint(){const k=curve.findIndex((v,i)=>i>0&&v-curve[i-1]<1);return !curve.length?'':k>0?`先考虑买 ${k} 台。再买一台，重点人群覆盖仅多 ${(curve[k]-curve[k-1]).toFixed(1)} 个百分点。`:`增购到 10 台时，重点人群覆盖预计 ${curve[9].toFixed(1)}%。`}
function drawer(){const r=d.row(id||g.buildings[0].id,p,sites()),values=d.curve(focus);return `<div class="row"><h2>计算依据与高级验证</h2>${btn('close','关闭')}</div><p>physicsV2 · ${esc(g.buildings.find(b=>b.id===id)?.name||g.buildings[0].name)}<br>当前 ${time(r.seconds)}　旧口径 ${time(r.legacy)}</p><p>${esc(r.detail)}</p><h4>保留现有 · K = 1…10 新购收益</h4><div class="curve">${values.map((v,i)=>`<div title="${v.toFixed(2)}%"><small>${v.toFixed(0)}</small><i style="height:${v}px"></i>${i+1}</div>`).join('')}</div><p>柱高为加权覆盖率（%）。楼栋达标以往返及准备合计不超过 240 秒为准。${current===0?'地形来自离线 DEM，坡度与人流为模型估算。':''}</p>${btn('stress','随机倒地压测 500 次')}<p>${result}</p><h4>临时封路</h4><input id="road" placeholder="例如：封闭图书馆附近道路"><div class="row">${btn('block','应用封路')}${btn('reset','恢复通行')}</div><p>${esc(notice)}</p>`}
function render(move=false){
 document.body.classList.toggle('night',p==='night');$('canvas').dataset.ready='false'
 $('nav').innerHTML=['查盲区','定方案','导出用'].map((t,i)=>btn('s'+(i+1),`<em>${i+1}</em>${t}`,step===i+1&&!advanced)).join('')
 $('#time').innerHTML=CAMPUS_PERIODS.map((t,i)=>btn(t.id,`${['早八','午间','傍晚','深夜'][i]}<small>${t.hours.slice(0,5)}</small>`,p===t.id)).join('')
 const total=g.buildings.length,n=map.refresh(id,p,sites(),step===1&&rings,step===2&&done,move),base=count(d.base),period=CAMPUS_PERIODS.find(t=>t.id===p)!
 $('footer').innerHTML=`<i></i>四分钟内　<i></i>超时或不通 ${id?'　｜　绿线畅通 · 黄线有坡 · 橙线费时 · 红虚线为直线':'　｜　拖动旋转 · 右键平移 · 滚轮缩放'} `
 const panel=$('main');let content=''
 if(advanced)content=drawer()
 else if(step===1){
 const demo=examples().slice(0,3),r=id?d.row(id,p,d.base):null,s=id?map.straight(id,d.base):null
 const missing=g.buildings.filter(b=>!Number.isFinite(d.row(b.id,p,d.base).seconds)).length
 content=`<small>${period.hours}　/　模拟现状 · ${d.base.length} 台</small><h1>四分钟能取回吗？</h1><div class="metric"><strong>${n}</strong> / ${total} 栋能取回</div><div class="bar"><i style="width:${n/total*100}%"></i></div><div class="row"><span>${total-n-missing} 栋超时</span><span>${missing} 栋无可用路线</span></div>${p==='night'?'<p>22:30 起室内点位关闭，需找室外立柱。</p>':''}<hr>${btn('ring',`<span class="toggle"></span>对比直线 180 米画圈`,rings)}${selector()}`
 if(r&&s){const max=Math.max(0,...r.segments.map(e=>Math.abs(e.grade)));content+=`<div class="detail"><b>往返 ${time(r.seconds)}</b><p>${Number.isFinite(r.seconds)?`${r.seconds>240?'超时 '+time(r.seconds-240):'四分钟内能取回'} · ${esc(name(r.site))}`:'无法到达开放的取机点。'}</p>${s.reason?`直线穿不过${s.reason}。`:''}${r.segments.some(e=>e.crowded)?'沿途人流拥挤。':''}${max>.025?`最大坡度 ${(max*100).toFixed(1)}%。`:''}<p>深夜：${time(d.row(id,'night',d.base).seconds)}</p></div>${btn('back','返回全校')}`}
 else content+=`<h4>典型盲区</h4>${demo.map(({b,s,r})=>btn('b:'+b.id,`<span>${esc(b.name)} <small>${s.reason?'绕过'+s.reason:''}</small></span> <b>${time(r.seconds)}　›</b>`)).join('')||'<p>暂无可达但超时的楼宇。</p>'}`
 content+=`<button class="primary" data-do="s2">制定改造方案　→</button>`
 }else if(step===2){content=`<small>现有 ${d.base.length} 台　/　模拟采购</small><h1>设备怎么摆？</h1><div class="pair">${btn('move','只挪现有',!add)}${btn('buy','保留并新购',!!add)}</div>${add?`<div class="counter">新增设备 ${btn('down','−')}<b>${add} 台</b>${btn('up','＋')}</div>`:'<p>不花购机费，仅调整现有机器的位置。</p>'}<h4>优先照顾</h4><div class="pair">${['全天均衡','傍晚操场','深夜宿舍'].map((s,i)=>btn('f'+i,s,['all','evening','night'][i]===focus)).join('')}</div><button class="primary" data-do="solve">${done?'重新计算':'优化布点'}</button>${done?`<hr><h4>${period.hours} · 四分钟内可取回</h4><div class="metric">${base}　→　<strong>${n}</strong> 栋</div><p>${d.sites.filter(k=>g.candidates.find(c=>c.nodeId===k)?.kind==='outdoor').length} 处室外 24 小时恒温立柱</p><p>${hint()}</p>${btn('s3','查看导出材料　→')}`:''}`}
 else content=`<div class="row"><h2>后勤立项</h2>${btn('md','下载建议单 ↓')}</div><p>${done?`改造后当前时段 ${n} 栋达标`:'当前为模拟现状，尚未优化。'}</p>${selector()}${card()}<div class="pair">${btn('html','下载取机卡 ↓')}${btn('print','打印本卡')}</div>`
 panel.innerHTML=content;panel.classList.toggle('paper',step===3&&!advanced)
 if($('#building'))$('#building').onchange=e=>choose((e.target as HTMLSelectElement).value)
}
function choose(key:string){id=key;render(true)}
function invalidate(){done=false;curve=[];d.sites=[...d.base]}
document.addEventListener('click',e=>{
 const b=(e.target as Element).closest('button');if(!b)return;const key=b.dataset.do||b.id
 if(key==='home')return map.home();if(key==='plus'||key==='minus')return map.zoomBy(key==='plus'?1.32:.76)
 if(key.startsWith('b:'))return choose(key.slice(2));if(key==='back')return choose('')
 if(/^s[123]$/.test(key)){step=+key[1];advanced=false;return choose(step===3?id||previewBuilding():'')}
 if(CAMPUS_PERIODS.some(t=>t.id===key)){p=key as PeriodId;result='';return render(!!id)}
 if(key==='expert'||key==='close')advanced=!advanced
 if(key==='ring')rings=!rings
 if(['up','down','buy','move','f0','f1','f2'].includes(key)){invalidate();if(key.startsWith('f'))focus=(['all','evening','night'] as const)[+key[1]];else add=key==='move'?0:key==='buy'?add||3:Math.max(1,Math.min(10,add+(key==='up'?1:-1)))}
 if(key==='solve'){curve=d.optimize(add,focus);done=true;return choose('')}
 if(key==='stress')result=`500 次中 ${d.stress(p)} 次达标（当前方案）`
 if(key==='block'||key==='reset'){notice=d.close(key==='block'?($('#road') as HTMLInputElement).value:'');invalidate();result=''}
 if(key==='md')return download('校园 AED 布点改造建议单.md',report(),'text/markdown;charset=utf-8')
 if(key==='html')return download('本楼黄金四分钟取机指引卡.html',`<!doctype html><meta charset="utf-8"><title>取机指引卡</title><style>article{font:20px/1.8 sans-serif;max-width:620px;margin:4vh auto;border:4px solid #186957;padding:36px;color:#163831}h2,h4{color:#08765f}small{font-size:15px}</style>${card()}`,'text/html')
 if(key==='print')return window.print();render()
})
function start(geo:CampusGeoJson,index:number){
 const campus=index===0?changqingCampus(raw):null
 if(campus)geo=campus.geojson
 const graph=campus?.graph??buildCampusGraph(geo);if(!graph.buildings.length||!graph.candidates.length||!graph.outdoorConnectivity.nodeCount)throw Error('缺少建筑、道路或取机点')
 const model=new Dispatch(graph);map?.dispose();g=graph;d=model;current=index;sceneName=index===4?'本地地图':menu.options[index].text;menu.selectedIndex=index;map=sandtable(g,geo,index===0,d,choose);id=notice=result='';advanced=done=rings=false;step=1;p='morning';curve=[];render()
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
