import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import raw from '../../data/campus_qilu_changqing.geojson?raw';
import { buildCampusGraph } from '../kernel/campusGraph';
import { getCampusElevationMap } from '../kernel/campusPhysicsV2';
import { createMulberry32 } from '../core/mulberry32';
import { facadeTexture } from './ProceduralTextures';

const graph = buildCampusGraph(JSON.parse(raw));
const elevations = getCampusElevationMap(graph);
const origin = graph.nodes.get('out_33')!;
const local = (p: { x: number; y: number }) => new THREE.Vector2(p.x - origin.x, origin.y - p.y);
const roads = [[31,32,33,34,22,35,36,39], [20,21,22,23,24]].map(ids => ids.map(n => {
  const id = `out_${n}`;
  return { p: local(graph.nodes.get(id)!), h: elevations.get(id)! };
}));
const [, , start, end] = roads[0];
const length = start.p.distanceTo(end.p);
const delta = end.h - start.h;
const along = end.p.clone().normalize();
const right = new THREE.Vector2(-along.y, along.x);
const onRoad = (s: number, r: number) => along.clone().multiplyScalar(s).addScaledVector(right, r);
const yaw = Math.atan2(along.x, along.y);
const buildings = graph.buildings.filter(b => ['宿舍2','宿舍3'].includes(b.name))
  .map(b => ({ ...b, ring: b.footprint.slice(0,-1).map(local) }));
document.querySelector('#grade')!.innerHTML = `${length.toFixed(1)} m <span>坡度 ${(100*delta/length).toFixed(2)}%</span>`;
document.querySelector('#elevation')!.textContent = `相对高程 ${start.h.toFixed(2)} → ${end.h.toFixed(2)} m`;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xefeada);
scene.fog = new THREE.Fog(0xefeada, 280, 490);
const camera = new THREE.PerspectiveCamera(41, 1, .15, 1100);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.append(renderer.domElement);
const controls = new OrbitControls(camera, renderer.domElement);
controls.maxPolarAngle = Math.PI * .488;
controls.minDistance = 3;
controls.maxDistance = 800;
const sun = new THREE.DirectionalLight(0xffe3ac, 2.25);
sun.position.set(-65, 110, 82);
sun.target.position.set(20, 0, 35);
sun.castShadow = true;
Object.assign(sun.shadow.camera, { left:-145, right:145, top:145, bottom:-145, near:1, far:310 });
sun.shadow.mapSize.set(3072,3072);
sun.shadow.normalBias = .07;
sun.shadow.bias = -.00012;
scene.add(sun, sun.target, new THREE.HemisphereLight(0xfff7ed, 0xc9c5b1, 1.65));
const random = createMulberry32(495);
const pick = (colors: number[]) => colors[Math.floor(random()*colors.length)];
const vector = (p: THREE.Vector2, y: number) => new THREE.Vector3(p.x, y, p.y);
const segments = roads.flatMap(path => path.slice(1).map((b,i) => {
  const a = path[i];
  const d = b.p.clone().sub(a.p);
  return { a, b, d, len2:d.lengthSq() };
}));
const samples = [...graph.nodes.values()].filter(n => n.layer === 'outdoor' && local(n).distanceTo(new THREE.Vector2(22,37)) < 150)
  .map(n => ({ p:local(n), h:elevations.get(n.id)! }));

// 路面按最近路段的纵向投影插值，路外渐变至周边节点的反距离加权高程。
function terrain(p: THREE.Vector2) {
  let min = Infinity, roadHeight = 0;
  for (const {a,b,d,len2} of segments) {
    const x = p.x-a.p.x, z = p.y-a.p.y;
    const t = THREE.MathUtils.clamp((x*d.x + z*d.y)/len2, 0, 1);
    const dist2 = (x-t*d.x)**2 + (z-t*d.y)**2;
    if (dist2 < min) {
      min = dist2;
      roadHeight = a.h + (b.h-a.h)*t;
    }
  }
  let total = 0, weight = 0;
  for (const {p:q,h} of samples) {
    const w = 1/Math.max(.001, p.distanceToSquared(q));
    total += w*h;
    weight += w;
  }
  const distance = Math.sqrt(min);
  const y = THREE.MathUtils.lerp(roadHeight, total/weight, THREE.MathUtils.smoothstep(distance, 6, 24));
  return { y:y-start.h, distance };
}
const ground = (p: THREE.Vector2) => terrain(p).y;
const width = 164, depth = 210, left = -60, top = -68;
const center = new THREE.Vector2(left+width/2, top+depth/2);
const groundMesh = new THREE.PlaneGeometry(width,depth,width*2,depth*2);
groundMesh.rotateX(-Math.PI/2).translate(center.x,0,center.y);
const vertices = groundMesh.attributes.position;
for (let i=0;i<vertices.count;i++) vertices.setY(i,ground(new THREE.Vector2(vertices.getX(i),vertices.getZ(i))));
groundMesh.computeVertexNormals();

// 道路与地表使用同一张米制网格，避免坡面穿插或路面悬空。
const atlas = document.createElement('canvas');
atlas.width = 3072; atlas.height = 4096;
const brush = atlas.getContext('2d')!;
brush.scale(atlas.width/width,atlas.height/depth);
brush.translate(-left,-top);
brush.fillStyle = '#a8b968';
brush.fillRect(left,top,width,depth);
for (let i=0;i<9000;i++) {
  brush.fillStyle = random()<.5 ? '#72894018' : '#dddc8e22';
  brush.fillRect(left+random()*width,top+random()*depth,random()*1.5,random()*.65);
}
function stroke(path: THREE.Vector2[], size:number, color:string) {
  brush.beginPath();
  path.forEach(p => brush.lineTo(p.x,p.y));
  brush.lineJoin = 'round';
  brush.lineWidth = size; brush.strokeStyle = color;
  brush.stroke();
}
const gates = [new THREE.Vector2(-7,64.5), new THREE.Vector2(29, -2.3)];
stroke([gates[0],new THREE.Vector2(-7,55)],5,'#d8c8ad');
stroke([gates[1],onRoad(14,0)],4,'#d8c8ad');
const paths = roads.map(path => path.map(n => n.p));
for (const path of paths) stroke(path,11,'#d9cdb7');
for (const {a,d,len2} of segments) {
  const normal = new THREE.Vector2(-d.y,d.x).normalize();
  for (let i=0;i<Math.sqrt(len2);i+=1.5) {
    const p = a.p.clone().addScaledVector(d,i/Math.sqrt(len2));
    stroke([p.clone().addScaledVector(normal,-5.5),p.addScaledVector(normal,5.5)],.055,'#ae9f8f');
  }
}
for (const path of paths) stroke(path,6.8,'#f0e0c6');
for (const path of paths) stroke(path,6.4,'#696d70');
brush.setLineDash([2.5,3.5]);
for (const path of paths) stroke(path,.14,'#f5d17f');
brush.setLineDash([]);
for (const s of [4,48]) {
  for (let r=-2.7;r<=2.71;r+=.675) stroke([onRoad(s-1.2,r),onRoad(s+1.2,r)],.37,'#fff6e1');
}
const map = new THREE.CanvasTexture(atlas);
map.colorSpace = THREE.SRGBColorSpace;
map.anisotropy = 8;
const surface = new THREE.Mesh(groundMesh,new THREE.MeshStandardMaterial({ map }));
surface.receiveShadow = true;
scene.add(surface);

// 相同几何体的静态小件按颜色、变换矩阵合批。
const cube = new THREE.BoxGeometry();
const crown = new THREE.IcosahedronGeometry(1,1);
const post = new THREE.CylinderGeometry(.44,.5,1,8);
const batches = new Map<THREE.BufferGeometry, { matrix:THREE.Matrix4; color:number }[]>();
function part(p:THREE.Vector2, y:number, w:number, h:number, d:number, color:number, angle=0, geo:THREE.BufferGeometry=cube) {
  const matrix = new THREE.Matrix4().makeRotationY(angle).scale(new THREE.Vector3(w,h,d)).setPosition(vector(p,y));
  if (!batches.has(geo)) batches.set(geo,[]);
  batches.get(geo)!.push({ matrix,color });
}
part(center,-7.25,width,1.5,depth,0x99735a);
part(center,-8.23,width+.5,.46,depth+.5,0xe5cb9e);
const edgeVerts:number[] = [];
function edge(a:THREE.Vector2,b:THREE.Vector2) {
  const count = a.distanceTo(b)*2;
  for (let i=0;i<count;i++) {
    const p=a.clone().lerp(b,i/count), q=a.clone().lerp(b,(i+1)/count);
    const u=vector(p,ground(p)), v=vector(q,ground(q));
    for (const vertex of [u,v,vector(q,-6.5),u,vector(q,-6.5),vector(p,-6.5)]) edgeVerts.push(...vertex.toArray());
  }
}
const corners = [[left,top],[left+width,top],[left+width,top+depth],[left,top+depth]].map(([x,z]) => new THREE.Vector2(x,z));
corners.forEach((a,i) => edge(a,corners[(i+1)%4]));
const sides = new THREE.BufferGeometry();
sides.setAttribute('position',new THREE.Float32BufferAttribute(edgeVerts,3));
sides.computeVertexNormals();
scene.add(new THREE.Mesh(sides,new THREE.MeshStandardMaterial({ color:0xbb996e,side:THREE.DoubleSide })));
const floor = new THREE.Mesh(new THREE.PlaneGeometry(2000,2000),new THREE.ShadowMaterial({opacity:.13}));
floor.rotation.x = -Math.PI/2; floor.position.y = -8.5; floor.receiveShadow = true;
scene.add(floor);

const labels: {el:HTMLDivElement; pos:THREE.Vector3}[] = [];
const facade = new THREE.MeshStandardMaterial({ map:facadeTexture(),side:THREE.DoubleSide });
const stone = 0xe8d6b8, dark = 0x334442, wood = 0xb76837;
for (const b of buildings) {
  const gate = gates[b.name==='宿舍2'?0:1];
  const base = ground(gate)+.16;
  const height = b.levels*graph.options.floorHeightM;
  const roof = base+height;
  const walls:number[] = [], uv:number[] = [];
  b.ring.forEach((p,i) => {
    const q = b.ring[(i+1)%b.ring.length];
    const len = p.distanceTo(q);
    const angle = -Math.atan2(q.y-p.y,q.x-p.x);
    const mid = p.clone().lerp(q,.5);
    const bays = Math.round(len/3.5);
    for (const [u,v] of [[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]]) {
      walls.push(...vector(u?q:p,base+height*v).toArray());
      uv.push(u*bays/4,v*b.levels/2);
    }
    part(mid,base-2,len+.08,4.1,.36,0xab9681,angle);
    part(mid,roof+.34,len+.18,.7,.35,stone,angle);
    part(mid,roof+.69,len+.3,.12,.55,0x817064,angle);
    for (let k=0;k<bays;k+=4) {
      part(p.clone().lerp(q,k/bays),base+height/2,.32,height,.44,stone,angle);
    }
    if (len>40) {
      const inward = new THREE.Vector2(q.y-p.y,p.x-q.x).normalize();
      const unit = mid.clone().addScaledVector(inward, THREE.ShapeUtils.isClockWise(b.ring) ? 7 : -7);
      part(unit,roof+1,5.5,2,4.4,0xc5ad90,angle);
      part(unit,roof+2.05,5.9,.2,4.8,0x73675e,angle);
    }
  });
  const shell = new THREE.BufferGeometry();
  shell.setAttribute('position',new THREE.Float32BufferAttribute(walls,3));
  shell.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  shell.computeVertexNormals();
  const block = new THREE.Mesh(shell,facade);
  block.castShadow = block.receiveShadow = true;
  const cap = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(b.ring)),new THREE.MeshStandardMaterial({color:0xab9c88,side:THREE.DoubleSide}));
  cap.rotation.x = Math.PI/2; cap.position.y = roof;
  cap.castShadow = cap.receiveShadow = true;
  scene.add(block,cap);
  const angle = b.name==='宿舍2' ? -.015 : -.33;
  part(gate,base+1.4,3.2,2.8,.55,dark,angle);
  part(gate,base+3,5.6,.3,3.5,stone,angle);
  part(gate,base-.12,5,.25,3.6,0xbba891,angle);
  const el = document.createElement('div');
  el.className = 'pin'; el.textContent = b.name;
  document.body.append(el);
  labels.push({el,pos:vector(gate,roof+3.5)});
}

function tree(p:THREE.Vector2, scale:number) {
  const y = ground(p);
  part(p,y+1.8*scale,.43*scale,4*scale,.43*scale,0x805532,0,post);
  const color = pick([0x6d8837,0x83943a,0x98a949,0x53753e,0x64873c,0xaaba52]);
  part(p,y+5.2*scale,2.5*scale,3.3*scale,2.5*scale,color,random()*6,crown);
  part(p.clone().add(new THREE.Vector2(1.1*scale,.9*scale)),y+4.5*scale,1.9*scale,2*scale,1.9*scale,color,random()*6,crown);
}
function clearOfBuildings(p:THREE.Vector2) {
  return buildings.every(({ring}) => {
    let inside = false;
    for (let i=0;i<ring.length;i++) {
      const a = ring[i], b = ring[(i+1)%ring.length];
      if ((a.y>p.y)!==(b.y>p.y) && p.x < (b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) inside=!inside;
      const v = b.clone().sub(a);
      const t = THREE.MathUtils.clamp(p.clone().sub(a).dot(v)/v.lengthSq(),0,1);
      if (a.clone().addScaledVector(v,t).distanceTo(p)<4.1) return false;
    }
    return !inside;
  });
}
for (let x=left+5;x<left+width-3;x+=9) {
  for (let z=top+5;z<top+depth-3;z+=9) {
    const p = new THREE.Vector2(x+random()*3,z+random()*3);
    if (terrain(p).distance<10 || !clearOfBuildings(p) || random()<.27 || gates.some(g => g.distanceTo(p)<15)) continue;
    tree(p,.72+random()*.67);
  }
}
for (const r of [-7.2,7.2]) {
  for (const s of [1,10,19,31,40,48]) {
    if (r<0 && s===10) continue;
    tree(onRoad(s,r),.87+random()*.3);
  }
  for (let s=1;s<49;s+=1.1) {
    if ((s>7 && s<17) || (s>21 && s<30)) continue;
    const p = onRoad(s,r);
    part(p,ground(p)+.36,.85,.5+random()*.46,.86,pick([0x708734,0x879441,0x57793a]),0,crown);
  }
}
for (const r of [-5.2,5.2]) {
  for (const s of [7,21,38,51]) {
    const p = onRoad(s,r), y=ground(p);
    part(p,y+2.5,.16,5,.16,dark,0,post);
    part(p,y+.23,.32,.5,.32,dark,0,post);
    part(onRoad(s,r*.86),y+5,1.6,.09,.1,dark,yaw);
    part(onRoad(s,r*.7),y+4.91,.8,.14,.34,0xfff3bc,yaw);
  }
  for (const s of [6,24,36,45]) {
    const side=Math.sign(r), y=ground(onRoad(s,r));
    for (let i=0;i<4;i++) part(onRoad(s,r+side*(.14*i-.21)),y+.48,.125,.08,2,wood,yaw);
    for (let i=0;i<3;i++) part(onRoad(s,r+side*.25),y+.62+i*.17,.08,.14,2,wood,yaw);
    for (const dz of [-.73,.73]) {
      part(onRoad(s+dz,r),y+.2,.42,.46,.12,dark,yaw);
      part(onRoad(s+dz,r+side*.31),y+.67,.06,.65,.09,dark,yaw);
    }
    const bin = onRoad(s+1.65,r);
    part(bin,y+.46,.61,.92,.61,0x366456,yaw);
    part(bin,y+.85,.64,.13,.64,dark,yaw);
    part(bin,y+.98,.67,.12,.67,0xceb995,yaw);
  }
}
const aed = onRoad(28,-5.25), aedY=ground(aed);
part(aed,aedY+1,.52,2,1.05,0xd13428,yaw);
part(aed,aedY+2.07,.85,.14,1.25,0xb22f23,yaw);
const sign = document.createElement('canvas');
sign.width = 256; sign.height = 320;
const ctx=sign.getContext('2d')!;
ctx.fillStyle='#fff8eb'; ctx.fillRect(0,0,256,320);
ctx.fillStyle='#ca3025';ctx.fillRect(98,36,60,160);ctx.fillRect(48,86,160,60);
ctx.font='bold 92px sans-serif';ctx.textAlign='center';ctx.fillText('AED',128,292);
const logo=new THREE.CanvasTexture(sign);
logo.colorSpace=THREE.SRGBColorSpace;
const panel = new THREE.Mesh(new THREE.PlaneGeometry(.9,1.125),new THREE.MeshBasicMaterial({map:logo}));
panel.position.copy(vector(onRoad(28,-4.98),aedY+1.3));
panel.rotation.y=yaw-Math.PI/2;
scene.add(panel);
for (const [geometry,items] of batches) {
  const group = new THREE.InstancedMesh(geometry,new THREE.MeshStandardMaterial({flatShading:true}),items.length);
  items.forEach(({matrix,color},i) => {
    group.setMatrixAt(i,matrix);
    group.setColorAt(i,new THREE.Color(color));
  });
  group.castShadow = group.receiveShadow = true;
  scene.add(group);
}

function walker(i:number) {
  const root = new THREE.Group();
  const coat = [0xef9938,0x37868c,0xe15d43,0xf4e5c9,0x4c679e,0x9886ac][i%6];
  function piece(parent:THREE.Group,y:number,w:number,h:number,d:number,color:number,z=0) {
    const mesh = new THREE.Mesh(cube,new THREE.MeshStandardMaterial({color}));
    mesh.scale.set(w,h,d);mesh.position.set(0,y,z);mesh.castShadow=true;
    parent.add(mesh);
  }
  piece(root,1.12,.4,.58,.28,coat);
  piece(root,1.55,.32,.34,.32,0xf0b589);
  piece(root,1.71,.35,.16,.35,0x43352e,-.02);
  piece(root,1.11,.34,.41,.17,0x354952,-.2);
  const limbs = [-1,1].map(side => {
    const leg = new THREE.Group(), arm = new THREE.Group();
    leg.position.set(side*.11,.85,0);
    arm.position.set(side*.26,1.34,0);
    piece(leg,-.4,.16,.78,.17,0x384657);
    piece(leg,-.78,.17,.13,.27,0xfff2dc,.045);
    piece(arm,-.23,.14,.5,.18,coat);
    piece(arm,-.53,.12,.16,.14,0xf0b589);
    root.add(leg,arm);
    return {leg,arm,side};
  });
  scene.add(root);
  const r = (i%4<2 ? -1 : 1)*(i%2===0?3.85:4.52);
  return (t:number) => {
    const progress = (24+i*19.3+t*(1.12+i*.027)) % 100;
    const s = 2+Math.min(progress,100-progress);
    const stride = Math.sin(t*(5.6+i*.14)+i);
    root.position.copy(vector(onRoad(s,r),delta*s/length+.035*Math.abs(stride)));
    root.rotation.y = yaw+(progress>50?Math.PI:0);
    for (const {leg,arm,side} of limbs) {
      leg.rotation.x = side*stride*.47;
      arm.rotation.x = -side*stride*.4;
    }
    return root;
  };
}
const walkers = Array.from({length:12},(_,i)=>walker(i));
const buttons = [...document.querySelectorAll('button')];
let mode=0;
const overview = vector(center,3);
function setView(i:number) {
  mode = i;
  buttons.forEach((b,j)=>b.setAttribute('aria-pressed',String(j===i)));
  scene.fog = i===0 ? null : new THREE.Fog(0xefeada, 280, 490);
  if (mode===0) {
    controls.target.copy(overview).add(vector(onRoad(0,13),0));
    const radius = Math.max(332,325/camera.aspect);
    camera.position.copy(controls.target).addScaledVector(new THREE.Vector3(-.82,.87,.38).normalize(),radius);
  } else if (mode===1) {
    controls.target.copy(vector(onRoad(24,0),5));
    camera.position.copy(vector(onRoad(68,47),42));
  } else if (mode===2) {
    controls.target.copy(vector(onRoad(26,-4),.32));
    camera.position.copy(vector(onRoad(35,2),2.25));
  } else {
    controls.target.copy(walkers[0](clock.getElapsedTime()).position).add(new THREE.Vector3(0,1,0));
    camera.position.copy(controls.target).add(vector(onRoad(-5,2.6),2.1));
  }
  controls.update();
}
buttons.forEach((b,i)=>b.onclick=()=>setView(i));
function resize() {
  camera.aspect=innerWidth/innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth,innerHeight);
  setView(mode);
}
const clock = new THREE.Clock();
window.addEventListener('resize',resize);
resize();
renderer.setAnimationLoop(() => {
  const t=clock.getElapsedTime();
  walkers.forEach((step,i)=>{
    const person = step(t);
    if (mode===3 && i===0) {
      const shift = person.position.clone().add(new THREE.Vector3(0,1,0)).sub(controls.target);
      controls.target.add(shift);
      camera.position.add(shift);
    }
  });
  controls.update();
  renderer.render(scene,camera);
  for (const {el,pos} of labels) {
    const p = pos.clone().project(camera);
    el.hidden = mode>1 || Math.abs(p.z)>1 || camera.position.distanceTo(pos)<40;
    el.style.transform = `translate(${(p.x+1)*innerWidth/2}px,${(1-p.y)*innerHeight/2}px) translate(-50%,-140%)`;
  }
  renderer.domElement.dataset.ready = 'true';
});
