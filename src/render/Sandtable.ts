import * as T from 'three'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import {blocks} from './Blocks'
import {relief} from './Relief'
import type {CampusGraph,CampusGeoJson,CampusGraphNode as Node} from '../kernel/campusGraph'
import {isCandidateAvailable,type PeriodId} from '../kernel/spatiotemporalMclp'
import type {Dispatch} from '../app/dispatchWorkflow'
import type {LivePlacementEvaluation} from '../kernel/reachabilityCache'
import {liveCoverage} from './LiveCoverage'
import {placementInteraction} from './PlacementInteraction'

import {CampusEnvironment} from './CampusEnvironment'
import {CampusFacadeFactory,type BuildingVisualMeta} from './materials/CampusFacadeFactory'
import {buildCampusTerrain} from '../kernel/campusTerrain'
import {buildBuildingDetailMeta,computeDetailedDoor} from '../kernel/campusDistricts'
import {computeBuildingDoor} from '../kernel/campusRealModel'

const V=T.Vector3
function campusMap(scene:T.Scene,renderer:T.WebGLRenderer,g:CampusGraph,geo:CampusGeoJson){
 const [west,south,east,north]=geo.bbox!
 const dx=111320*Math.cos(g.origin.lat*Math.PI/180),dy=110540
 const cx=((west+east)/2-g.origin.lon)*dx,cy=((south+north)/2-g.origin.lat)*dy
 const flat=(n:{x:number,y:number})=>new T.Vector2(n.x-cx,cy-n.y)
 const project=(lon:number,lat:number):[number,number]=>[(lon-g.origin.lon)*dx-cx,cy-(lat-g.origin.lat)*dy]
 const terrain=buildCampusTerrain(g,(x,y)=>({x:x-cx,z:cy-y})),height=terrain.sampler
 const details=buildBuildingDetailMeta(g,geo),factory=new CampusFacadeFactory(),roof=new Map<string,number>()
 const landmarks=new Set([...g.buildings].sort((a,b)=>b.areaM2-a.areaM2).slice(0,15).map(b=>b.id))
 const metas=g.buildings.map((b):BuildingVisualMeta=>{
  const detail=details.get(b.id),door=detail?computeDetailedDoor(g,b):computeBuildingDoor(g,b)
  const footprint=b.footprint.map(v=>flat(v).toArray() as [number,number]);if(footprint[0].every((n,i)=>n===footprint.at(-1)![i]))footprint.pop()
  const baseElevation=terrain.buildingBaseRel(b.id),floorHeight=detail?.floorHeightM??(b.category==='dormitory'?3.1:3.6)
  roof.set(b.id,baseElevation+.15+b.levels*floorHeight)
  const stadium=b.category==='sports'||/体育馆|艺体中心|礼堂/.test(b.name)
  return {id:b.id,footprint,levels:b.levels,floorHeight,baseElevation,isHero:false,isLandmark:!!detail||landmarks.has(b.id),
   foundationDepth:Math.max(2.5,...footprint.map(([x,z])=>baseElevation-height(x,z)+1.15)),door:door?flat(door).toArray() as [number,number]:undefined,
   hasNightGateLock:['teaching','sports','library','canteen'].includes(b.category),roofType:stadium?'arch_stadium':'flat_parapet',
   facadeTheme:stadium?'stadium_arc':b.category==='dormitory'?'dorm_balcony':b.category==='library'||/图书馆|重点实验室/.test(b.name)?'glass_library':b.category==='teaching'||b.id.charCodeAt(b.id.length-1)%2?'red_brick':'modern_teaching'}
 })
 const env=new CampusEnvironment(scene,renderer,geo,project,metas.map(m=>m.footprint),Math.hypot((east-west)*dx,(north-south)*dy)/2,height)
 // 正交沙盘只保留实体校界，外围由画布底色接管。
 for(const o of scene.children)if(o.renderOrder===-100)o.visible=false
 scene.add(factory.build(metas));env.setVisualMode('realistic',true)
 const bounds=new T.Box3().setFromPoints(env.boundaryProfile)
 const barriers=env.barriers.map(({a,b,reason})=>({kind:reason.startsWith('围墙')?'围墙':'水域',points:[new T.Vector2(...a),new T.Vector2(...b)]}))
 function update(_safe:Set<string>,_locked:Set<string>,_selected:string,night:number){
  factory.setTacticalMix(night)
 }
 function pick(ray:T.Raycaster){const hit=ray.intersectObjects(factory.picks.map(p=>p.mesh),false)[0];if(!hit)return
  return factory.picks.find(p=>p.mesh===hit.object)?.ranges.find(r=>hit.faceIndex!>=r.startFace&&hit.faceIndex!<r.endFace)?.buildingId}
 return {height,bounds,barriers,flat,env,floorHeights:new Map(metas.map(m=>[m.id,m.floorHeight!])),models:{roof,update,pick}}
}
export function sandtable(g:CampusGraph,geo:CampusGeoJson,real:boolean,d:Dispatch,select:(id:string)=>void,selectAed:(key:string)=>void,onLive:(v:LivePlacementEvaluation)=>void,onMove:(from:string,to:string)=>void){
 const canvas=document.querySelector('canvas')!, labels=document.querySelector('#pins')!
 const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,powerPreference:'high-performance'})
 renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=true
 const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,1,18000), controls=new OrbitControls(camera,canvas)
 controls.minPolarAngle=Math.PI/6;controls.maxPolarAngle=55*Math.PI/180;controls.screenSpacePanning=false
 const sun=new T.DirectionalLight(0xffeccb,2.1),sky=new T.HemisphereLight(0xfffdfa,0xc6c9bf,1.8)
 if(!real)scene.add(sun,sky,sun.target);sun.castShadow=true;sun.shadow.mapSize.setScalar(4096);sun.shadow.normalBias=.56;sun.shadow.bias=-.00012
 const campus=real?campusMap(scene,renderer,g,geo):null
 const flat=campus?.flat??((n:{x:number,y:number})=>new T.Vector2(n.x,-n.y))
 const land=campus??relief(scene,g,geo,false), h=land.height, models=campus?.models??blocks(scene,g,h), box=land.bounds,center=box.getCenter(new V()),size=box.getSize(new V()),span=Math.max(size.x,size.z)
 sun.position.copy(center).add(new V(-.65,1,.45).multiplyScalar(span));sun.target.position.copy(center)
 const r=span*.74; Object.assign(sun.shadow.camera,{left:-r,right:r,top:r,bottom:-r,far:span*3});sun.shadow.camera.updateProjectionMatrix()
 let zoom=1,flight=false,night=0,goal=0,selected='',safe=new Set<string>(),locked=new Set<string>(),last=0,changed=0
 const aim=center.clone(),eye=new V(.13,1.06,1).normalize().multiplyScalar(6500)
 function resize(){
  const w=innerWidth,H=innerHeight,left=w>760?Math.min(400,w*.32):0
  renderer.setSize(w,H);const unit=Math.max((size.x+.14*size.z)/(w-left-60),(.76*size.z+.11*size.x+size.y)/(H-190))
  Object.assign(camera,{left:-unit*w/2,right:unit*w/2,top:unit*H/2,bottom:-unit*H/2});camera.setViewOffset(w,H,-left/2,-14,w,H);camera.updateProjectionMatrix();controls.minZoom=.65;controls.maxZoom=Math.max(4,span/115)
 }
 resize();window.addEventListener('resize',resize);camera.position.copy(center).add(eye);controls.target.copy(center);controls.update()
 function home(){aim.copy(center);zoom=1;flight=true}
 controls.addEventListener('start',()=>flight=false)
 let editing=false
 const pointer=new T.Vector2(),ray=new T.Raycaster()
 canvas.onpointerdown=e=>pointer.set(e.clientX,e.clientY)
 canvas.onpointerup=e=>{if(pointer.distanceTo(new T.Vector2(e.clientX,e.clientY))>4)return;ray.setFromCamera(new T.Vector2(e.clientX/innerWidth*2-1,1-e.clientY/innerHeight*2),camera);const id=models.pick(ray);if(!id)return
  if(editing||!g.buildings.find(b=>b.id===id)?.isAuxiliary)select(id)
 }
 const node=(id:string)=>g.nodes.get(id)!, candidate=(id:string)=>g.candidates.find(c=>c.nodeId===id)
 function straight(id:string,sites:string[]){
  const b=g.buildings.find(b=>b.id===id)!,a=flat(b.centroid), nearest=sites.slice().sort((i,j)=>a.distanceTo(flat(node(i)))-a.distanceTo(flat(node(j))))[0]
  const end=nearest?flat(node(nearest)):a, delta=end.clone().sub(a)
  let at=Infinity,reason=''
  for(const wall of land.barriers)for(let i=1;i<wall.points.length;i++){
   const p=wall.points[i-1],q=wall.points[i].clone().sub(p),den=delta.cross(q);if(!den)continue
   const v=p.clone().sub(a),t=v.cross(q)/den,u=v.cross(delta)/den
   if(t>=0&&t<=1&&u>=0&&u<=1&&t<at){at=t;reason=wall.kind}
  }
  return {a,end,nearest,distance:delta.length(),reason,hit:reason?a.clone().lerp(end,at):end}
 }
 const pins:{el:HTMLElement,pos:T.Vector3}[]=[]
 function pin(pos:T.Vector3,text:string,kind='',key=''){
  const el=document.createElement('span');el.className=kind;el.textContent=text;labels.append(el);pins.push({el,pos})
  if(key){
   el.dataset.node=key;el.title=(editing?kind==='candidate'?'添加 ':'移除 ':'查看 ')+candidate(key)!.label
   el.tabIndex=0;el.setAttribute('role','button');el.setAttribute('aria-label',el.title)
   el.onclick=()=>selectAed(key);el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();el.click()}}
  }
 }
 const layer=new T.Group();scene.add(layer)
 const point=(p:T.Vector2,y=2)=>new V(p.x,h(p.x,p.y)+y,p.y)
 function flyToSite(key:string){
  aim.copy(point(flat(node(key)),5));zoom=T.MathUtils.clamp((camera.top-camera.bottom)/260,1,controls.maxZoom);flight=true
  for(const {el} of pins)el.classList.toggle('chosen',el.dataset.node===key)
 }
 const temp=new T.Object3D()
 const floors=campus?.floorHeights??new Map(g.buildings.map(b=>[b.id,b.category==='sports'?6.8:g.options.floorHeightM??3.5]))
 const coverage=liveCoverage(scene,g,flat,h,models.roof,floors)
 const interaction=placementInteraction(g,d,scene,camera,controls,labels,coverage,key=>point(flat(node(key)),4),h,onLive,onMove,()=>{flight=false})
 function refresh(id:string,p:PeriodId,sites:string[],rings:boolean,plan:boolean,focus:boolean,edit=false,facility='',draggable=false){
  editing=edit
  selected=id;goal=+(p==='night');campus?.env.setVisualMode(goal?'tactical':'realistic');changed=performance.now()
  labels.replaceChildren();pins.length=0;layer.children.forEach(o=>{if(o instanceof T.Mesh){o.geometry.dispose();o.material.dispose();if(o instanceof T.InstancedMesh)o.dispose()}});layer.clear()
  const result=interaction.reset(p,sites,rings,draggable)
  safe=new Set(Object.keys(result.buildings).filter(key=>result.buildings[key].maxFloor>0));locked=new Set(goal?g.buildings.filter(b=>['teaching','sports','library','canteen'].includes(b.category)).map(b=>b.id):[])
  models.update(safe,locked,id,night)
  const lines:{a:T.Vector3,b:T.Vector3,c:number,w:number}[]=[]
  function strip(a:T.Vector2,b:T.Vector2,c:number,w:number,dash=false,up=3){
   const n=Math.ceil(a.distanceTo(b)/(dash?11:6));for(let i=0;i<n;i++){lines.push({a:point(a.clone().lerp(b,i/n),up),b:point(a.clone().lerp(b,(i+(dash?.59:1))/n),up),c,w})}
  }
  const row=id?d.row(id,p,sites):null
  if(row){
   const s=straight(id,sites),closed=s.nearest&&!isCandidateAvailable(candidate(s.nearest)!,p)
   if(s.nearest)strip(s.a,s.end,0xb50936,3.2,true,7)
   if(s.reason||closed){const door=node(g.buildings.find(b=>b.id===candidate(s.nearest)?.buildingId)?.portalNodeId||'');pin(point(s.reason?s.hit:door?flat(door):s.end,7),'×  '+(s.reason||'夜间锁门'),'stop')}
   const pts=row.path.map(flat);let max=0,busy=false
   row.segments.forEach((v,i)=>{if(!pts[i+1])return;const grade=Math.abs(v.grade);strip(pts[i],pts[i+1],v.crowded||grade>.08?0xff8900:grade>.03?0xffd43b:0x00c89c,5);if(grade>Math.abs(row.segments[max].grade))max=i;if(!busy&&v.crowded){pin(point(pts[i]),'人流拥堵','slow');busy=true}})
   const slope=Math.abs(row.segments[max]?.grade);if(slope>.025&&pts[max])pin(point(pts[max]),`${slope>.08?'陡坡':'坡度'} ${(100*slope).toFixed(1)}%`,'slow')
   pin(point(s.a,models.roof.has(id)?models.roof.get(id)!-h(s.a.x,s.a.y)+4:20),g.buildings.find(b=>b.id===id)!.name,'origin')
   if(focus){const bb=new T.Box3().setFromPoints([s.a,s.end,...pts].map(q=>point(q))),dim=bb.getSize(new V());bb.getCenter(aim);zoom=Math.min(controls.maxZoom,Math.max(1,Math.min((camera.right-camera.left)*.58/(dim.x+dim.z*.18+125),(camera.top-camera.bottom)*.58/(dim.z*.8+dim.x*.15+125))));flight=true}
  }else if(focus)home()
  for(const [i,key] of sites.entries()){
   const c=candidate(key),a=flat(node(key)),out=c?.kind==='outdoor',off=c&&!isCandidateAvailable(c,p),top=point(a,out?85:35)
   if(editing||!id||key===row?.site){
    pin(top,off?'已锁 · AED':c?.facilityType!=='indoor_public'?'✚ 24h':'✚ AED',off?'off':out?'pillar':'aed',key)
    interaction.bind(pins.at(-1)!.el,i)
   }
   if(plan&&!id&&!d.base.includes(key))pins.at(-1)!.el.setAttribute('data-planned','true')
  }
  layer.visible=!!lines.length
  if(editing)for(const c of g.candidates){if((!facility||c.facilityType===facility)&&!sites.includes(c.nodeId))pin(point(flat(node(c.nodeId)),5),'＋','candidate',c.nodeId)}
  if(!id)for(const b of d.selectableBuildings().filter(b=>b.isPrimaryLandmark===true)){const a=flat(b.centroid);pin(new V(a.x,models.roof.get(b.id)??20,a.y),locked.has(b.id)?'已锁 · '+b.shortName:b.shortName,locked.has(b.id)?'lock':'place')}
  if(!lines.length)return safe.size
  const mesh=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshBasicMaterial({transparent:true,depthTest:false,depthWrite:false,toneMapped:false,fog:false}),lines.length);mesh.renderOrder=40;mesh.frustumCulled=false
  const axis=new V(0,1,0);lines.forEach(({a,b,c,w},i)=>{temp.position.lerpVectors(a,b,.5);temp.scale.set(w,a.distanceTo(b)+.4,w);temp.quaternion.setFromUnitVectors(axis,b.clone().sub(a).normalize());temp.updateMatrix();mesh.setMatrixAt(i,temp.matrix);mesh.setColorAt(i,new T.Color(c))});temp.quaternion.identity();layer.add(mesh)
  return safe.size
 }
 const warm=new T.Color(0xffeccb),cool=new T.Color(0x6baaff),day=new T.Color(0xfffdfa),dark=new T.Color(0x5396db)
 function frame(now:number){
  const dt=Math.min(100,now-last);last=now
  if(flight){const t=1-Math.exp(-dt/135);controls.target.lerp(aim,t);camera.position.lerp(aim.clone().add(eye),t);camera.zoom+=(zoom-camera.zoom)*t;camera.updateProjectionMatrix();if(Math.abs(camera.zoom-zoom)<.001&&aim.distanceTo(controls.target)<.1)flight=false}
  controls.update();camera.updateMatrixWorld()
  if(night!==goal){night+=Math.sign(goal-night)*Math.min(Math.abs(goal-night),dt/700);sun.color.lerpColors(warm,cool,night);sky.color.lerpColors(day,dark,night);sun.intensity=2.1-night*1.68;sky.intensity=1.8-night*1.37;models.update(safe,locked,selected,night)}
  coverage.frame(now)
  campus?.env.update(now);if(scene.fog instanceof T.FogExp2)scene.fog.density=0
  renderer.setClearColor(new T.Color(0xe5e9dd).lerp(new T.Color(0x0d202b),night),1)
  const mesh=layer.children.at(-1);if(mesh instanceof T.InstancedMesh)mesh.count=Math.ceil(mesh.instanceMatrix.count*T.MathUtils.clamp((now-changed)/700,0,1))
  const used:number[][]=[];for(const {pos,el} of pins){const pt=pos.clone().project(camera),x=(1+pt.x)*innerWidth/2,y=(1-pt.y)*innerHeight/2;const small=['place','lock','candidate'].includes(el.className);let dy=y
   if(!small)while(used.some(([a,b])=>Math.abs(x-a)<116&&Math.abs(dy-b)<38))dy-=40
   el.hidden=x<(innerWidth>760?Math.min(420,innerWidth*.34):50)||x>innerWidth-55||dy<113||dy>(innerWidth>760?innerHeight-100:innerHeight*.66-80)||(small&&used.some(([a,b])=>Math.abs(x-a)<(el.className==='candidate'?60:158)&&Math.abs(dy-b)<42))
   if(!el.hidden&&el.classList.contains('pillar'))el.style.setProperty('--beam',`${y-dy+85*Math.sin(controls.getPolarAngle())*innerHeight*camera.zoom/(camera.top-camera.bottom)}px`)
   if(!el.hidden){used.push([x,dy]);el.style.transform=`translate(${x}px,${dy}px) translate(-50%,-100%)`}
  }
  interaction.frame()
  renderer.render(scene,camera);canvas.dataset.calls=String(renderer.info.render.calls);canvas.dataset.ready=String(!flight&&night===goal&&now-changed>750)
 }
 renderer.setAnimationLoop(frame)
 return {straight,refresh,home,flyToSite,focusSite:interaction.focusSite,zoomBy:(k:number)=>{flight=false;camera.zoom=T.MathUtils.clamp(camera.zoom*k,controls.minZoom,controls.maxZoom);camera.updateProjectionMatrix()},dispose(){renderer.setAnimationLoop(null);window.removeEventListener('resize',resize);interaction.dispose();controls.dispose();scene.traverse(o=>{if(o instanceof T.Mesh||o instanceof T.Line){o.geometry.dispose();for(const m of [o.material].flat()){m.map?.dispose();m.dispose()}if(o instanceof T.InstancedMesh)o.dispose()}});sun.shadow.dispose();renderer.dispose()}}
}
