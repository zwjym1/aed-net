import * as T from 'three'
import type {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import type {CampusGraph} from '../kernel/campusGraph'
import type {PeriodId} from '../kernel/spatiotemporalMclp'
import type {LivePlacementEvaluation} from '../kernel/reachabilityCache'
import type {Dispatch} from '../app/dispatchWorkflow'
import type {liveCoverage} from './LiveCoverage'
import './placement.css'
import {audio} from '../ui/dispatchAudio'

const kinds={indoor_public:'▣ 室内壁挂',indoor_24h_staffed:'⌂ 宿管站 24h',outdoor_24h_pillar:'▥ 室外恒温立柱'}
const fmt=new Intl.NumberFormat('zh-CN')

export function placementInteraction(g:CampusGraph,d:Dispatch,scene:T.Scene,camera:T.Camera,controls:OrbitControls,
 labels:Element,coverage:ReturnType<typeof liveCoverage>,point:(key:string)=>T.Vector3,height:(x:number,z:number)=>number,
 onLive:(v:LivePlacementEvaluation)=>void,onMove:(from:string,to:string)=>void,stopFlight:()=>void){
 const targets=g.candidates.map(c=>{
  const marker=document.createElement('div')
  marker.className='snap-point';marker.hidden=true
  const label=kinds[c.facilityType??(c.kind==='outdoor'?'outdoor_24h_pillar':'indoor_public')]
  marker.textContent=label[0];marker.dataset.nodeId=c.nodeId
  return {key:c.nodeId,pos:point(c.nodeId),label,marker,x:0,y:0}
 })
 const byId=new Map(targets.map(t=>[t.key,t]))
 const bubble=document.createElement('div')
 bubble.className='coverage-bubble'
 const title=document.createElement('strong'),gain=document.createElement('b'),shared=document.createElement('i')
 bubble.append(title,gain,' · ',shared)
 const segments=144,vertices=new T.BufferAttribute(new Float32Array(targets.length*segments*6),3)
 const geo=new T.BufferGeometry().setAttribute('position',vertices)
 const rings=new T.LineSegments(geo,new T.LineBasicMaterial({color:0x9ddfff,toneMapped:false,depthWrite:false,transparent:true,opacity:.95}))
 rings.frustumCulled=false;scene.add(rings)
 function circle(index:number,key:string){
  const center=byId.get(key)!.pos
  const offset=index*segments*2
  for(let i=0;i<=segments;i++){
   const angle=i*Math.PI*2/segments,x=center.x+180*Math.cos(angle),z=center.z+180*Math.sin(angle),y=height(x,z)+1.6
   if(i)vertices.setXYZ(offset+2*i-1,x,y,z)
   if(i<segments)vertices.setXYZ(offset+2*i,x,y,z)
  }
  vertices.needsUpdate=true
 }
 let sites:string[]=[],period:PeriodId='morning',enabled=false,active=-1
 const pins:HTMLElement[]=[]
 let drag:{index:number,pointer:number,x:number,y:number,moved:boolean,to:string,rotate:boolean,near:typeof targets}|undefined
 function evaluate(index:number,to:string|null=null){
  active=index
  const result=d.evaluateLivePlacement(sites,index,to,{periodId:period})
  coverage.update(d.getReachabilityTable(result.timeSlot,result.weather),result,index>=0)
  onLive(result)
  const m=result.focusMetrics
  bubble.hidden=!m
  if(m){
   title.textContent=`${to?byId.get(to)!.label+' · ':''}本台覆盖 ${fmt.format(m.ownCoveredPeople)} 人`
   gain.textContent=`独立覆盖 +${fmt.format(m.netAddedPeople)} 人`
   shared.textContent=`与隔壁重叠 ${Math.round(m.overlapPct)}%`
  }
  if(rings.visible&&index>=0)circle(index,to??sites[index])
  return result
 }
 function reset(p:PeriodId,keys:string[],show:boolean,draggable:boolean){
  release();pins.length=0;sites=keys;period=p;enabled=draggable
  labels.append(bubble);rings.visible=show
  geo.setDrawRange(0,keys.length*segments*2)
  if(show)keys.forEach((key,i)=>circle(i,key))
  return evaluate(-1)
 }
 function frame(){
  if(bubble.hidden)return
  const pin=pins[active]
  if(!pin||pin.hidden){bubble.style.visibility='hidden';return}
  bubble.style.visibility='visible'
  const r=pin.getBoundingClientRect(),x=T.MathUtils.clamp(r.left+r.width/2,150,innerWidth-150)
  bubble.style.transform=`translate(${x}px,${r.top<183?r.bottom+8:r.top-78}px) translateX(-50%)`
 }
 let moveFrame=0
 function release(){
  cancelAnimationFrame(moveFrame);moveFrame=0
  if(!drag)return
  const {index,pointer,rotate,near}=drag,pin=pins[index]
  drag=undefined;controls.enableRotate=rotate
  pin.classList.remove('dragging');pin.style.removeProperty('translate')
  if(pin.hasPointerCapture(pointer))pin.releasePointerCapture(pointer)
  for(const t of near){t.marker.remove();t.marker.hidden=true;t.marker.classList.remove('snap')}
 }
 function finish(commit:boolean){
  if(!drag)return
  const {index,to,moved}=drag
  release()
  if(commit&&moved)audio.play(to?'drop':'invalid')
  if(commit&&to)onMove(sites[index],to)
  else if(moved||!commit){if(rings.visible)circle(index,sites[index]);evaluate(-1)}
 }
 function cancel(){finish(false)}
 function escape(e:KeyboardEvent){if(e.key==='Escape')cancel()}
 window.addEventListener('blur',cancel);window.addEventListener('keydown',escape)
 function bind(pin:HTMLElement,index:number){
  pins[index]=pin
  pin.onpointerenter=()=>{if(!drag)evaluate(index)}
  pin.onpointerleave=()=>{if(!drag&&active===index)evaluate(-1)}
  if(!enabled)return
  pin.classList.add('movable');pin.removeAttribute('title')
  let suppressClick=false
  pin.addEventListener('click',e=>{if(suppressClick&&e.detail){e.stopImmediatePropagation();suppressClick=false}},true)
  pin.onpointerdown=e=>{
   if(drag||e.button!==0||!e.isPrimary)return
   stopFlight();suppressClick=false;pin.setPointerCapture(e.pointerId)
   const near=targets.filter(t=>!sites.includes(t.key))
   if(active!==index)evaluate(index)
   drag={index,pointer:e.pointerId,x:e.clientX,y:e.clientY,moved:false,to:'',rotate:controls.enableRotate,near}
   controls.enableRotate=false
   const pt=new T.Vector3()
   for(const t of near){
    pt.copy(t.pos).project(camera);t.x=(1+pt.x)*innerWidth/2;t.y=(1-pt.y)*innerHeight/2
    t.marker.style.transform=`translate(${t.x}px,${t.y}px) translate(-50%,-50%)`
    labels.append(t.marker)
   }
  }
  let x=0,y=0
  function preview(){
   moveFrame=0
   if(!drag)return
   if(!drag.moved&&Math.hypot(x-drag.x,y-drag.y)<5)return
   if(!drag.moved){
    audio.play('lift');drag.moved=suppressClick=true;pin.classList.add('dragging')
   }
   let nearest:typeof targets[number]|undefined,best=32
   for(const t of drag.near){
    const dist=Math.hypot(x-t.x,y-t.y)
    if(t.marker.hidden!==(dist>145))t.marker.hidden=dist>145
    if(dist<best){best=dist;nearest=t}
   }
   const to=nearest?.key??''
   if(to!==drag.to){
    byId.get(drag.to)?.marker.classList.remove('snap')
    nearest?.marker.classList.add('snap');drag.to=to
    evaluate(index,to||null)
   }
   pin.style.translate=`${(nearest?.x??x)-drag.x}px ${(nearest?.y??y)-drag.y-18}px`
  }
  pin.onpointermove=e=>{
   if(drag?.pointer!==e.pointerId)return
   x=e.clientX;y=e.clientY
   if(!moveFrame)moveFrame=requestAnimationFrame(preview)
  }
  pin.onpointerup=e=>{
   if(drag?.pointer!==e.pointerId)return
   // 松手可能早于下一帧，按最终坐标确认吸附。
   if(moveFrame||drag.moved){
    cancelAnimationFrame(moveFrame);x=e.clientX;y=e.clientY;preview()
   }
   finish(true)
  }
  pin.onlostpointercapture=pin.onpointercancel=e=>{if(drag?.pointer===e.pointerId)cancel()}
 }
 return {reset,bind,frame,focusSite:(key:string)=>evaluate(sites.indexOf(key)),dispose(){release();window.removeEventListener('blur',cancel);window.removeEventListener('keydown',escape)}}
}
