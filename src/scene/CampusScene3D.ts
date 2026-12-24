import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { applySchedulingOrbitPolicy, isSchedulingFpvEnabled, setSchedulingFpvEnabled, startFlyTo, type FlyToParams, type SmoothCameraFlight } from './schedulingCamera';
import type { AedNode, AedPreset } from '../types/aed';
import type { PlanEvaluation, PresetRuntime } from '../ui/coverageEngine';
import { humanNodeLabel } from '../ui/humanLabels';
import { ProceduralBuilding } from './ProceduralBuilding';
import type { Rescue } from './rescue';
import { VisualThemeController } from './VisualThemeController';
import { GeoJsonCampusLayer } from './GeoJsonCampusLayer';
import { defaultCampusGeoJson } from '../data/defaultCampusGeoJson';
import { CameraRig } from './CameraRig';
import { WayfindingLayer } from './WayfindingLayer';
export type ViewMode='god'|'chase'|'fpv';

const green = 0x10b981;
const clamp = (v:number) => T.MathUtils.clamp(v,0,1);
const ease = (v:number) => v < .5 ? 4*v**3 : 1-4*(1-v)**3;
const up = new T.Vector3(0,1,0);
function release(root:T.Object3D) {
  root.removeFromParent();
  const materials = new Set<T.Material>(), geometries = new Set<T.BufferGeometry>();
  root.traverse(o => {
    if (o instanceof T.InstancedMesh) o.dispose();
    if ('geometry' in o) {
      const m = o as T.Mesh;
      geometries.add(m.geometry);
      for(const mat of [m.material].flat()) materials.add(mat);
    }
  });
  geometries.forEach(g=>g.dispose());
  const textures=new Set<T.Texture>();
  materials.forEach(m=>{if('map' in m && m.map instanceof T.Texture)textures.add(m.map);m.dispose()});
  textures.forEach(t=>t.dispose());
}
function signal(geometry:T.BufferGeometry,color:number,opacity=1) {
  const mesh = new T.Mesh(geometry,new T.MeshBasicMaterial({color,transparent:true,opacity,depthTest:false,depthWrite:false}));
  mesh.renderOrder=50;
  return mesh;
}
function ring(color:number) {
  const r=signal(new T.RingGeometry(4,4.8,48),color);
  r.rotation.x=-Math.PI/2;
  return r;
}

export class CampusScene3D {
  private renderer = new T.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
  private scene = new T.Scene();
  private camera = new T.OrthographicCamera(-1,1,1,-1,.5,2500);
  readonly theme=new VisualThemeController(this.scene);
  private campus?:GeoJsonCampusLayer;
  private mapData:unknown=defaultCampusGeoJson;
  private bounds=new T.Box3();
  private rig!:CameraRig;
  private way?:WayfindingLayer;
  private transition=new T.PerspectiveCamera(65,1,.15,2500);
  private blend=0;
  private lastFrame=0;
  private distance:HTMLElement;
  private vignette:HTMLElement;
  private _mode:ViewMode='god';
  get mode(){return this._mode}
  set mode(value:ViewMode){
    // FPV 默认关闭：保留旧第一人称底层类与分支代码，仅阻止进入 fpv 模式。
    this._mode = value==='fpv' && !isSchedulingFpvEnabled() ? 'chase' : value;
  }
  private flight?:SmoothCameraFlight;
  /** 开启/关闭 FPV 入口（默认关闭，配置开关集中管理）。 */
  setFpvEnabled(enabled:boolean){setSchedulingFpvEnabled(enabled)}
  private controls = new OrbitControls(this.camera,this.renderer.domElement);
  private model!: ProceduralBuilding;
  private runtime!: PresetRuntime;
  private plan!: PlanEvaluation;
  private ray = new T.Raycaster();
  private factor=1;
  private flat=0;
  private spread={start:0,from:1,to:1};
  private tilt={start:0,from:0,to:0};
  private fly?: (now:number)=>void;
  private markers:{node:AedNode,from:AedNode,base:ReturnType<typeof ring>,pin:HTMLElement}[]=[];
  private weights:{node:AedNode,el:HTMLElement}[]=[];
  private moved=0;
  private ball=signal(new T.SphereGeometry(1.9,18,12),0xffffff);
  private halo=signal(new T.SphereGeometry(3.4,18,12),green,.55);
  private alarm=ring(0xef4444);
  private lines:ReturnType<typeof signal>[]=[];
  private note:HTMLElement;
  private tip:HTMLElement;
  private observer:ResizeObserver;
  private pointer?:T.Vector2;
  private press?:T.Vector2;
  private hovered:string|null=null;
  private path?:Rescue;
  private elapsed=0;
  xray=false;
  onPick=(id:string)=>{};
  onDrag=()=>{};
  tick=(now:number)=>{};

  constructor(private host:HTMLElement) {
    const {renderer,scene,controls}=this;
    host.append(renderer.domElement);
    renderer.domElement.setAttribute('aria-label','三维救援场景');
    this.note=this.tag('route-note'); this.tip=this.tag('room-tip');
    renderer.setPixelRatio(Math.min(devicePixelRatio,2));
    renderer.shadowMap.enabled=true;
    renderer.shadowMap.type=T.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate=false;
    scene.add(this.ball,this.halo,this.alarm);
    this.distance=this.tag('run-distance');this.vignette=this.tag('heartbeat');
    this.distance.style.cssText='position:absolute;left:50%;top:16%;transform:translateX(-50%);font:bold 16px system-ui;color:white;background:#09111ed9;padding:8px 18px;border-radius:24px;pointer-events:none';
    this.vignette.style.cssText='position:absolute;inset:0;pointer-events:none;background:radial-gradient(ellipse,transparent 48%,#ea4011 105%)';
    this.ball.renderOrder=55;this.halo.renderOrder=54;
    applySchedulingOrbitPolicy(controls);
    controls.addEventListener('start',()=>{this.fly=undefined;this.flight?.cancel();this.flight=undefined;this.onDrag()});
    const canvas=renderer.domElement;
    canvas.onpointerdown=e=>{this.press=new T.Vector2(e.clientX,e.clientY)};
    canvas.onpointermove=e=>{this.pointer=e.buttons?undefined:new T.Vector2(e.clientX,e.clientY)};
    canvas.onpointerleave=()=>{this.pointer=undefined};
    canvas.onclick=e=>{
      const p=new T.Vector2(e.clientX,e.clientY);
      if(!this.press || this.press.distanceTo(p)>4)return;
      const id=this.pick(p); if(id)this.onPick(id);
    };
    this.observer=new ResizeObserver(()=>{this.resize();if(this.model)this.frameCamera(0)});
    this.observer.observe(host);this.resize();
    renderer.setAnimationLoop(()=>this.draw(performance.now()));
  }
  private resize(){
    const w=this.host.clientWidth,h=this.host.clientHeight;
    this.renderer.setSize(w,h);Object.assign(this.camera,{left:-w/2,right:w/2,top:h/2,bottom:-h/2});this.camera.updateProjectionMatrix();
  }
  /** 调度视角平滑运镜：flyTo({ target, position, durationMs })。 */
  flyTo(params:FlyToParams){
    this.fly=undefined;
    this.flight?.cancel();
    this.flight=startFlyTo(this.camera,this.controls.target,params);
  }
  private tag(cls:string){const el=document.createElement('div');el.className=cls;el.hidden=true;this.host.append(el);return el}
  private project(el:HTMLElement,v:T.Vector3){
    const p=v.clone().project(this.camera);el.hidden=false;
    el.style.left=`${(p.x+1)*50}%`;el.style.top=`${(1-p.y)*50}%`;
  }
  private point(n:AedNode,f=this.factor){return new T.Vector3(n.x,(n.z-this.runtime.floors[0])*12*f+2,n.y)}
  importMap(data:unknown){
    const campus=new GeoJsonCampusLayer(data,this.bounds);
    if(this.campus)release(this.campus);
    this.mapData=data;this.campus=campus;this.scene.add(campus);
    this.renderer.shadowMap.needsUpdate=true;
    return `已载入本校实景：${campus.buildings} 栋建筑 · ${campus.roads} 条道路`;
  }
  load(runtime:PresetRuntime,layout:AedPreset,plan:PlanEvaluation){
    this.blend=0;this.rig=new CameraRig(runtime);
    const box=new T.Box3().setFromPoints(layout.nodes.map(n=>new T.Vector3(n.x,0,n.y))).expandByVector(new T.Vector3(16,1,23));
    if(!box.equals(this.bounds)){
      this.bounds=box;this.theme.center(box.getCenter(new T.Vector3()));this.importMap(this.mapData);
    }
    if(this.model)release(this.model);
    this.weights.forEach(w=>w.el.remove());this.weights=[];
    this.markers.forEach(m=>{m.pin.remove();release(m.base)});this.markers=[];
    this.runtime=runtime;this.model=new ProceduralBuilding(runtime,layout,plan);this.scene.add(this.model);
    this.hovered=null;this.tip.hidden=true;
    for(const e of runtime.preset.edges.filter(e=>e.kind==='stair_up')){
      const node=runtime.nodeById.get(e.src)!;
      const back=runtime.preset.edges.find(b=>b.src===e.dst&&b.dst===e.src);
      const el=this.tag('weight');el.textContent=`↑${+e.costSec.toFixed(1)}s ↓${back?+back.costSec.toFixed(1):'—'}s`;
      this.weights.push({node,el});
    }
    this.changePlan(plan);this.renderer.shadowMap.needsUpdate=true;this.frameCamera(0);
  }
  changePlan(plan:PlanEvaluation){
    this.plan=plan;this.model.setPlan(plan);this.moved=performance.now();
    const old=this.markers;
    this.markers=plan.aedNodeIds.map(id=>{
      const node=this.runtime.nodeById.get(id)!;
      const prev=old.shift();
      const pin=prev?.pin??this.tag('aed-pin');pin.innerHTML='<i></i><span>AED</span>';
      const base=prev?.base??ring(green);
      if(!prev){
        const diamond=signal(new T.OctahedronGeometry(3),green);diamond.position.z=4;diamond.scale.z=1.55;base.add(diamond);
        this.scene.add(base);
      }
      return {node,from:prev?.node??node,base,pin};
    });
    old.forEach(m=>{release(m.base);m.pin.remove()});
  }
  view(flat:boolean,spread:boolean,ms=1100){
    const now=performance.now();
    this.spread={start:now,from:this.factor,to:spread?2.6:1};
    this.tilt={start:now,from:this.flat,to:flat?1:0};
    this.frameCamera(ms);
  }
  private frameCamera(ms:number,focus?:AedNode){
    const {camera,controls,host}=this;
    const start=performance.now(), target=controls.target.clone(), zoom=camera.zoom;
    const a=new T.Spherical().setFromVector3(camera.position.clone().sub(target));
    this.controls.maxZoom=8;
    const flat=!!this.tilt.to;
    const theta=flat?0:-.43,phi=flat?.001:Math.PI/4;
    const direction=new T.Vector3().setFromSphericalCoords(335,phi,theta);
    const right=up.clone().cross(direction).normalize(),vertical=direction.clone().cross(right).normalize();
    const points=this.runtime.preset.nodes.map(n=>this.point(n,flat?0:this.spread.to));
    const box=new T.Box3().setFromPoints(points);const center=box.getCenter(new T.Vector3());
    const bounds=new T.Box2().setFromPoints(points.map(p=>new T.Vector2(p.dot(right),p.dot(vertical))));
    const size=bounds.getSize(new T.Vector2());
    const span=flat?this.runtime.physics.rPlanar2dM*2:0;
    const scale=Math.min(host.clientWidth*.74/(size.x+55),(host.clientHeight-178)/Math.max(size.y+50,span),5.6);
    const dest=center.addScaledVector(right,(bounds.min.x+bounds.max.x)/2-center.dot(right));
    dest.addScaledVector(vertical,(bounds.min.y+bounds.max.y)/2-center.dot(vertical)-44/scale);
    if(focus)dest.lerp(this.point(focus,this.spread.to),.1).addScaledVector(vertical,-18/scale);
    this.fly=(now)=>{
      const u=ms?ease(clamp((now-start)/ms)):1;
      controls.target.lerpVectors(target,dest,u);
      camera.position.setFromSphericalCoords(335,T.MathUtils.lerp(a.phi,phi,u),a.theta+Math.atan2(Math.sin(theta-a.theta),Math.cos(theta-a.theta))*u).add(controls.target);
      camera.zoom=T.MathUtils.lerp(zoom,scale*(focus?1.05:1),u);camera.updateProjectionMatrix();
      if(u===1)this.fly=undefined;
    };
    this.fly(start);
  }
  private pick(p:T.Vector2):string|null{
    if(this.blend>0)return null;
    this.ray.setFromCamera(new T.Vector2(2*p.x/this.host.clientWidth-1,1-2*p.y/this.host.clientHeight),this.camera);
    const hits=this.ray.intersectObjects(this.model.targets,false);
    return hits.find(hit=>this.flat<.5||this.runtime.nodeById.get(hit.object.userData.id)!.z===this.runtime.floors[0])?.object.userData.id??null;
  }
  route(path?:Rescue){
    this.path=path;this.elapsed=0;this.lines.forEach(release);this.lines=[];
    if(this.way){release(this.way);this.way=undefined}
    if(!path)return;
    if(path.legs.length){this.way=new WayfindingLayer(path,this.runtime);this.scene.add(this.way)}
    this.frameCamera(480,path.victim);
    for(const leg of path.legs){
      const line=signal(new T.CylinderGeometry(.85,.85,1,10),leg.stage==='携机折返'?0x10b981:0x047857,.9);
      this.scene.add(line);this.lines.push(line);
    }
  }
  progress(seconds:number){this.elapsed=seconds}
  private animatePath(now:number){
    const path=this.path;
    this.alarm.visible=!!path;this.ball.visible=this.halo.visible=!!path?.legs.length;this.note.hidden=true;
    if(!path)return;
    const pulse=(now%850)/850;
    this.alarm.position.copy(this.point(path.victim));this.alarm.scale.setScalar(.7+pulse);this.alarm.material.opacity=1-pulse*.8;
    this.alarm.material.color.set(this.elapsed>=path.stats.total&&this.elapsed<=this.runtime.physics.tGoldenSec?green:0xef4444);
    path.legs.forEach((leg,i)=>{
      const line=this.lines[i],v=this.point(leg.from),d=this.point(leg.to).sub(v);
      const u=clamp((this.elapsed-leg.start)/(leg.end-leg.start));
      line.visible=u>0&&d.lengthSq()>0;
      if(line.visible){line.position.copy(v).addScaledVector(d,u/2);line.scale.y=d.length()*u;line.quaternion.setFromUnitVectors(up,d.clone().normalize())}
      if(this.elapsed>=leg.start){
        this.ball.position.copy(v).addScaledVector(d,u);this.halo.position.copy(this.ball.position);
        this.halo.scale.setScalar(leg.from===leg.to?1+Math.sin(Math.PI*u)*2:1);
        this.note.hidden=true;
        if(leg.note&&u<1){this.note.textContent=leg.note;this.project(this.note,this.ball.position)}
      }
    });
  }
  private follow(now:number){
    const {mode,way,path,elapsed,host,rig,camera,transition}=this;
    const dt=now-this.lastFrame;this.lastFrame=now;
    const running=mode!=='god'&&way&&path;
    this.blend=clamp(this.blend+(running?dt/430:-dt/800));
    this.controls.enabled=this.blend===0;
    this.distance.hidden=!running;
    this.vignette.hidden=!running||elapsed<=180||elapsed>=path.stats.total;
    if(!this.vignette.hidden)this.vignette.style.opacity=String(.36+.24*Math.cos(2*Math.PI*1.6*(elapsed-180)/20));
    if(way)way.visible=!!running;
    if(mode!=='god'&&path&&way){
      this.distance.textContent=way.update(mode,elapsed,now);
      rig.update(mode,path,elapsed,now,host.clientWidth/host.clientHeight);
    }
    if(this.blend===0)return camera;
    if(this.blend===1)return rig.camera;
    const t=ease(this.blend);
    transition.position.lerpVectors(camera.position,rig.camera.position,t);
    transition.quaternion.slerpQuaternions(camera.quaternion,rig.camera.quaternion,t);
    // Normalize the perspective matrix at the orbit focus before morphing projections.
    const m=transition.projectionMatrix.elements;
    for(let i=0;i<16;i++)m[i]=T.MathUtils.lerp(camera.projectionMatrix.elements[i],rig.camera.projectionMatrix.elements[i]/335,t);
    transition.projectionMatrixInverse.copy(transition.projectionMatrix).invert();
    return transition;
  }
  private draw(now:number){
    if(!this.model)return;
    this.tick(now);
    const phase=clamp((now-this.spread.start)/550);
    const f=T.MathUtils.lerp(this.spread.from,this.spread.to,1-(1-phase)**3*Math.cos(5*phase));
    const flat=T.MathUtils.lerp(this.tilt.from,this.tilt.to,ease(clamp((now-this.tilt.start)/1100)));
    if(f!==this.factor||flat!==this.flat)this.renderer.shadowMap.needsUpdate=true;
    this.factor=f;this.flat=flat;
    this.fly?.(now);
    if(this.flight&&!this.flight.update(now))this.flight=undefined;
    this.controls.update();this.camera.updateMatrixWorld();
    const active=this.follow(now);
    const mix=this.theme.update(now,active.position);
    this.campus?.update(mix);
    this.model.update(f,flat,this.xray,now);this.model.theme(mix,this.blend>.65);this.model.updateMatrixWorld();
    const id=this.pointer?this.pick(this.pointer):null;
    if(id!==this.hovered){this.model.hover(id);this.hovered=id;this.renderer.domElement.style.cursor=id?'pointer':'grab'}
    if(id&&this.pointer){
      const t=this.plan.responseByNode.get(id)!;this.tip.hidden=false;
      this.tip.textContent=`${humanNodeLabel(this.runtime.preset,id)} · ${isFinite(t)?t.toFixed(1)+' s':'不可达'}`;
      this.tip.style.left=`${Math.min(this.pointer.x+14,innerWidth-208)}px`;this.tip.style.top=`${Math.max(8,this.pointer.y-42)}px`;
    }else this.tip.hidden=true;
    const u=clamp((now-this.moved)/500),spring=1-(1-u)**3*Math.cos(5*u);
    for(const m of this.markers){
      const p=this.point(m.from).lerp(this.point(m.node),spring);p.y*=1-flat;
      m.base.visible=true;m.base.position.copy(p);m.base.scale.setScalar(1+.28*Math.sin(now*.005));
      this.project(m.pin,p);
    }
    for(const w of this.weights){if(this.xray&&flat<.5)this.project(w.el,this.point(w.node).addScaledVector(up,6*f));else w.el.hidden=true}
    this.animatePath(now);
    if(this.blend>.15){
      for(const m of this.markers){m.pin.hidden=true;m.base.visible=false}
      for(const w of this.weights)w.el.hidden=true;
      this.note.hidden=true;this.ball.visible=this.halo.visible=this.alarm.visible=false;
      for(const line of this.lines)line.visible=false;
    }
    this.renderer.render(this.scene,active);
  }
  dispose(){
    this.renderer.setAnimationLoop(null);this.observer.disconnect();this.controls.dispose();
    this.scene.traverse(o=>{if(o instanceof T.DirectionalLight)o.shadow.dispose()});
    release(this.scene);this.renderer.dispose();this.host.replaceChildren();
  }
}
