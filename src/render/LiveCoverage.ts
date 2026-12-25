import * as T from 'three'
import type {CampusGraph} from '../kernel/campusGraph'
import type {ReachabilityTable,LivePlacementEvaluation} from '../kernel/reachabilityCache'
import {getCampusElevationMap} from '../kernel/campusPhysicsV2'
import {POPULATION_TOTAL_DOTS} from '../kernel/campusPopulation'

type Flat=(n:{x:number,y:number})=>T.Vector2
type Height=(x:number,z:number)=>number

function batch(scene:T.Scene,geometry:T.BufferGeometry,material:T.ShaderMaterial,order:number){
 const mesh=new T.Mesh(geometry,material)
 material.side=T.DoubleSide;material.forceSinglePass=true
 mesh.frustumCulled=false;mesh.renderOrder=order
 scene.add(mesh)
}

function ribbons(scene:T.Scene,g:CampusGraph,flat:Flat,h:Height,table:ReachabilityTable){
 const positions:number[]=[],offsets:number[]=[],sides:number[]=[],indices:number[]=[]
 type Span={start:number,end:number,first:number,last:number}
 const spans=new Map<string,Span>()
 const layers:Span[][]=[[],[],[],[]]
 const elevation=getCampusElevationMap(g)
 for(const edge of table.outdoorEdges){
  const a=flat(g.nodes.get(edge.src)!),b=flat(g.nodes.get(edge.dst)!)
  const length=a.distanceTo(b)
  // 与取机路线的陡坡提示一致，只截断光带，不改动路由与人数。
  if(!length||Math.abs(elevation.get(edge.dst)!-elevation.get(edge.src)!)/length>.08)continue
  const steps=Math.ceil(length/4),dx=(b.x-a.x)/length,dz=(b.y-a.y)/length
  const start=sides.length,first=indices.length
  for(let j=0;j<=steps;j++){
   const s=j*length/steps,i=sides.length
   const x=a.x+dx*s,z=a.y+dz*s,y=h(x,z)+.55
   for(const side of [-1,1]){
    const ox=-side*dz,oz=side*dx
    positions.push(x,y,z);sides.push(side)
    offsets.push(ox,(h(x+ox*5,z+oz*5)+.55-y)/5,oz)
   }
   if(j)indices.push(i-2,i-1,i,i,i-1,i+1)
  }
  spans.set(edge.edgeId,{start,end:sides.length,first,last:indices.length})
 }
 const geometry=new T.BufferGeometry()
 const tint=new T.BufferAttribute(new Float32Array(sides.length*4),4).setUsage(T.DynamicDrawUsage)
 geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3))
 geometry.setAttribute('across',new T.Float32BufferAttribute(sides,1))
 geometry.setAttribute('roadOffset',new T.Float32BufferAttribute(offsets,3))
 geometry.setAttribute('tint',tint)
 const order=new T.BufferAttribute(new Uint32Array(indices.length),1).setUsage(T.DynamicDrawUsage)
 geometry.setIndex(order)
 batch(scene,geometry,new T.ShaderMaterial({transparent:true,depthWrite:false,toneMapped:false,
  uniforms:{viewHeight:{get value(){return window.innerHeight}}},
  vertexShader:`attribute float across; attribute vec4 tint; attribute vec3 roadOffset;
   uniform float viewHeight;
   varying float lateral; varying vec4 shade;
   void main(){
    lateral=across;shade=vec4(tint.rgb,tint.a<2.? .2:.96);
    vec2 normal=(mat3(modelViewMatrix)*roadOffset).xy;
    vec2 tangent=normalize((mat3(modelViewMatrix)*vec3(roadOffset.z,0.,-roadOffset.x)).xy);
    float pixels=abs(dot(normal,vec2(-tangent.y,tangent.x)))*projectionMatrix[1][1]*viewHeight*.5;
    float halfWidth=min(tint.a/max(.01,pixels),6.);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position+halfWidth*roadOffset,1.);
   }`,
  fragmentShader:`varying float lateral; varying vec4 shade;
   void main(){
    float d=abs(lateral);
    float aa=clamp(length(vec2(dFdx(lateral),dFdy(lateral)))*.5,.05,.3);
    float core=1.-smoothstep(.53-aa,.53+aa,d);
    float outer=1.-smoothstep(.68-aa,1.,d);
    vec3 ink=mix(shade.rgb*.12,shade.rgb,core);
    gl_FragColor=vec4(ink,shade.a*outer*mix(.61,1.,core));
    #include <colorspace_fragment>
   }`
 }),4)
 const near=new T.Color(0x10b981),far=new T.Color(0x34d399),color=new T.Color()
 return (v:LivePlacementEvaluation,focused:boolean)=>{
  for(const layer of layers)layer.length=0
  for(const edge of v.edges){
   const span=spans.get(edge.edgeId)
   if(!span||edge.roundTripSec>240)continue
   const fade=T.MathUtils.smoothstep(edge.roundTripSec,120,240)
   const priority=focused?(edge.status==='other_only'?0:edge.status==='focus_overlap'?3:2):(fade>0?1:2)
   layers[priority].push(span)
   if(!focused)color.copy(near).lerp(far,fade)
   else color.setHex(priority===0?0x94a3b8:priority===3?0xf59e0b:0x10b981)
   // 第四分量存目标半宽（像素），冷灰支路最细，临界路段渐细但不断线。
   const width=focused?(priority===0?1.6:priority===3?4:3.5):3.5-1.2*fade
   for(let i=span.start;i<span.end;i++)tint.setXYZW(i,color.r,color.g,color.b,width)
  }
  // 只提交可达边；同一绘制批次内先画背景，最后画重叠段，避免交叉口被遮盖。
  let count=0
  for(const layer of layers)for(const span of layer){
   for(let j=span.first;j<span.last;j++)order.array[count++]=indices[j]
  }
  geometry.setDrawRange(0,count)
  order.needsUpdate=true;tint.needsUpdate=true
 }
}

function waterlines(scene:T.Scene,g:CampusGraph,flat:Flat,roof:Map<string,number>,floorHeights:Map<string,number>){
 const positions:number[]=[],indices:number[]=[],top:number[]=[]
 const buildings=new Map<string,{base:number,step:number,start:number,end:number}>()
 for(const b of g.buildings){
  if(b.isAuxiliary)continue
  const ring=b.footprint.map(flat)
  if(ring.length&&ring[0].equals(ring.at(-1)!))ring.pop()
  const step=floorHeights.get(b.id)??(b.category==='sports'?6.8:g.options.floorHeightM)
  const base=roof.get(b.id)!-step*b.levels,start=top.length
  for(const p of ring){
   const i=top.length
   positions.push(p.x,base,p.y,p.x,base,p.y);top.push(0,1)
   const next=i+2===start+2*ring.length?start:i+2
   indices.push(i,i+1,next,next,i+1,next+1)
  }
  // 沿水位外伸一圈窄边，让俯视时的分界不被立面遮住。与罩体共享同一批次。
  const direction=T.ShapeUtils.isClockWise(ring)?1:-1
  for(let j=0;j<ring.length;j++){
   const a=ring[j],b=ring[(j+1)%ring.length],i=top.length
   const normal=new T.Vector2(a.y-b.y,b.x-a.x).setLength(direction*.85)
   for(const p of [a,b]){
    positions.push(p.x,base,p.y,p.x+normal.x,base,p.y+normal.y)
    top.push(3,3)
   }
   indices.push(i,i+1,i+2,i+2,i+1,i+3)
  }
  // 顶面独立顶点，避免把整个封顶面着成亮边。
  const cap=top.length
  for(const p of ring){positions.push(p.x,base,p.y);top.push(2)}
  for(const [a,b,c] of T.ShapeUtils.triangulateShape(ring,[]))indices.push(cap+a,cap+b,cap+c)
  buildings.set(b.id,{base,step,start,end:top.length})
 }
 const geometry=new T.BufferGeometry()
 const rise=new T.BufferAttribute(new Float32Array(top.length),1).setUsage(T.DynamicDrawUsage)
 geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3))
 geometry.setAttribute('part',new T.Float32BufferAttribute(top,1))
 geometry.setAttribute('rise',rise);geometry.setIndex(indices)
 batch(scene,geometry,new T.ShaderMaterial({transparent:true,depthWrite:false,toneMapped:false,
  polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-3,
  uniforms:{emerald:{value:new T.Color(0x10b981)},rim:{value:new T.Color(0x6ee7b7)}},
  vertexShader:`attribute float rise,part; varying float below,level;
   void main(){
    level=rise;below=part>2.5?0.:(part>1.?10.:rise*(1.-part));
    vec3 p=position;p.y+=rise*min(1.,part);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
   }`,
  fragmentShader:`uniform vec3 emerald,rim; varying float below,level;
   void main(){
    if(level<=0.)discard;
    float edge=1.-smoothstep(.25,.6+min(2.,fwidth(below)),below);
    gl_FragColor=vec4(mix(emerald,rim,edge),.36+.62*edge);
    #include <colorspace_fragment>
   }`
 }),5)
 function update(v:LivePlacementEvaluation){
  for(const [id,b] of buildings)rise.array.fill((v.buildings[id]?.maxFloor??0)*b.step,b.start,b.end)
  rise.needsUpdate=true
 }
 return {buildings,update}
}

export function liveCoverage(scene:T.Scene,g:CampusGraph,flat:Flat,h:Height,roof:Map<string,number>,floorHeights:Map<string,number>){
 const water=waterlines(scene,g,flat,roof,floorHeights)
 let roads:ReturnType<typeof ribbons>|undefined
 const geometry=new T.PlaneGeometry(2,2)
 const covered=new T.InstancedBufferAttribute(new Float32Array(POPULATION_TOTAL_DOTS),1).setUsage(T.DynamicDrawUsage)
 geometry.setAttribute('covered',covered)
 const clock={value:0}
 const mask=new Uint8Array(POPULATION_TOTAL_DOTS)
 const from=new Float32Array(POPULATION_TOTAL_DOTS)
 let fadeStart=0,fading=false
 const material=new T.ShaderMaterial({transparent:true,depthTest:false,depthWrite:false,toneMapped:false,
  uniforms:{clock,hot:{value:new T.Color(0xf97316)},safe:{value:new T.Color(0xe2f7f0)}},
  vertexShader:`attribute float covered; uniform float clock;
   varying vec2 local; varying float protection,pulse;
   void main(){
    local=position.xy;protection=covered;
    pulse=(1.-covered)*sin(clock*2.3+float(gl_InstanceID)*2.4);
    vec4 center=modelViewMatrix*instanceMatrix*vec4(0.,0.,0.,1.);
    float radius=clamp(10.*projectionMatrix[1][1],.016,.026)/projectionMatrix[1][1];
    center.xy+=local*radius*mix(1.+.09*pulse,.58,covered);
    gl_Position=projectionMatrix*center;
   }`,
  fragmentShader:`uniform vec3 hot,safe; varying vec2 local; varying float protection,pulse;
   void main(){
    float r=length(local);
    float glow=.68*(1.-smoothstep(.15,.42,r))+.32*(1.-smoothstep(.1,1.,r));
    gl_FragColor=vec4(mix(hot,safe,protection),glow*mix(.92+.08*pulse,.56,protection));
    #include <colorspace_fragment>
   }`
 })
 const people=new T.InstancedMesh(geometry,material,POPULATION_TOTAL_DOTS)
 people.instanceMatrix.setUsage(T.DynamicDrawUsage);people.count=0
 people.frustumCulled=false;people.renderOrder=6;scene.add(people)
 const target=new Float32Array(3*POPULATION_TOTAL_DOTS),origin=new Float32Array(target.length)
 let population:ReachabilityTable['population']|undefined,moving=false,start=0
 function update(table:ReachabilityTable,v:LivePlacementEvaluation,focused:boolean){
  roads??=ribbons(scene,g,flat,h,table)
  roads(v,focused);water.update(v)
  if(!population||v.dotMask.some((state,i)=>state!==mask[i])){
   from.set(covered.array);mask.set(v.dotMask)
   fading=!!population;fadeStart=performance.now()
   if(!fading){covered.array.set(mask);covered.needsUpdate=true}
  }
  if(population===table.population)return
  moving=population!==undefined&&population.timeSlot!==table.timeSlot
  start=performance.now();population=table.population
  people.count=population.dots.length
  const matrices=people.instanceMatrix.array
  population.dots.forEach((dot,i)=>{
   const p=flat({x:dot.x,y:dot.z}),b=dot.buildingId?water.buildings.get(dot.buildingId):undefined
   const j=i*3,k=i*16+12
   target[j]=p.x;target[j+1]=b?b.base+(dot.floor-.5)*b.step:h(p.x,p.y)+1.5;target[j+2]=p.y
   for(let c=0;c<3;c++){
    origin[j+c]=matrices[k+c]
    if(!moving)matrices[k+c]=target[j+c]
   }
  })
  people.instanceMatrix.needsUpdate=true
 }
 function frame(now:number){
  clock.value=now*.001
  if(fading){
   const t=T.MathUtils.smoothstep(now-fadeStart,0,180)
   for(let i=0;i<people.count;i++)covered.array[i]=T.MathUtils.lerp(from[i],mask[i],t)
   covered.needsUpdate=true;fading=t<1
  }
  if(!moving)return
  const elapsed=now-start,matrices=people.instanceMatrix.array
  for(let i=0;i<people.count;i++){
   const t=T.MathUtils.smoothstep(elapsed-(i*73%260),0,1100)
   for(let c=0;c<3;c++){
    const j=i*3+c
    matrices[i*16+12+c]=T.MathUtils.lerp(origin[j],target[j],t)
   }
  }
  people.instanceMatrix.needsUpdate=true
  moving=elapsed<1360
 }
 return {update,frame}
}
