import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createMulberry32 } from '../core/mulberry32';
import { facadeTexture, pitchTexture, trackTexture } from './ProceduralTextures';

type Tags = Record<string,string>;
type V = THREE.Vector2;
const v = (x:number, z:number) => new THREE.Vector2(x,z);
const pair = (p:unknown): p is number[] => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

function readFeatures(data: unknown) {
  const parts: {tags:Tags; points:V[]}[] = [];
  const bounds = new THREE.Box2();
  type Feature = {geometry?:{type:string;coordinates:unknown}; properties?:Tags & {tags?:Tags}};
  const features = (data as {features?:Feature[]})?.features;
  if (!Array.isArray(features)) return parts;
  for (const feature of features) {
    const g = feature?.geometry;
    const c = g?.coordinates;
    if (!g || !Array.isArray(c)) continue;
    const paths = g.type==='MultiPolygon' ? c.map(p=>p?.[0]) : g.type==='MultiLineString' ? c :
      g.type==='Polygon' ? [c[0]] : g.type==='LineString' ? [c] : g.type==='Point' ? [[c]] : [];
    for (const path of paths) {
      if (!Array.isArray(path)) continue;
      const points = path.filter(pair).map(([x,y])=>v(x,y));
      if (!points.length) continue;
      points.forEach(p=>bounds.expandByPoint(p));
      parts.push({tags:feature.properties?.tags ?? feature.properties ?? {}, points});
    }
  }
  const origin = bounds.getCenter(v(0,0));
  const scale = v(111320*Math.cos(origin.y*Math.PI/180),-110540);
  for (const {points} of parts) for (const p of points) p.sub(origin).multiply(scale);
  return parts;
}

function surface(points:V[], y:number, sports=false) {
  const shape = new THREE.Shape(points.map(p=>v(p.x,-p.y)));
  const geo = new THREE.ShapeGeometry(shape).rotateX(-Math.PI/2).translate(0,y,0);
  if (sports) {
    const bounds = new THREE.Box2().setFromPoints(points);
    const size = bounds.getSize(v(0,0));
    const {position,uv} = geo.attributes;
    for (let i=0;i<position.count;i++) {
      const a=(position.getX(i)-bounds.min.x)/size.x, b=(position.getZ(i)-bounds.min.y)/size.y;
      uv.setXY(i,size.x>size.y?a:b,size.x>size.y?1-b:a);
    }
  }
  return geo;
}

export class GeoJsonCampusLayer extends THREE.Group {
  buildings = 0;
  roads = 0;
  private readonly transitions: ((t:number)=>void)[] = [];

  constructor(data: unknown, core: THREE.Box3) {
    super();
    const center = core.getCenter(new THREE.Vector3());
    this.position.set(center.x,0,center.z);
    const clear = new THREE.Box2(v(core.min.x-center.x,core.min.z-center.z),v(core.max.x-center.x,core.max.z-center.z)).expandByScalar(2);
    const parts = readFeatures(data);
    const random = createMulberry32(715);
    const batches = new Map<THREE.MeshStandardMaterial,THREE.BufferGeometry[]>();
    const material = (color:number, dark=0x142e45, opacity=1) => {
      const m = new THREE.MeshStandardMaterial({color,roughness:.87,transparent:opacity<1});
      const start = m.color.clone(), end = new THREE.Color(dark);
      this.transitions.push(t=>{
        m.color.lerpColors(start,end,t);
        m.opacity = 1-(1-opacity)*t;
      });
      return m;
    };
    const grass = material(0x83a966,0x101e30), park = material(0x699d5a,0x10273a);
    const lake = material(0x439fae,0x114158), curb = material(0xd7d1bb,0x243d53);
    lake.roughness=.32;
    const asphalt = material(0x62686c,0x182e42), paint = material(0xfff9da,0x46788c);
    const wall = material(0xffffff,0x102c50,.42), roof = material(0xbdb6a7,0x122947,.5);
    const trim = material(0xe6d5b9,0x20506a,.55);
    const track = material(0xffffff,0x22334b), court = material(0xffffff,0x193651), field = material(0xffffff,0x183c43);
    const batch = (m:THREE.MeshStandardMaterial,g:THREE.BufferGeometry) => {
      if (!batches.has(m)) batches.set(m,[]);
      batches.get(m)!.push(g);
    };
    const box = (m:THREE.MeshStandardMaterial,p:V,y:number,w:number,h:number,d:number,angle=0) => {
      const geo = new THREE.BoxGeometry(w,h,d);
      if (m===wall) {
        const uv=geo.attributes.uv;
        for (let i=0;i<uv.count;i++) uv.setXY(i,uv.getX(i)*Math.max(1,Math.round(w/3.6))/4,uv.getY(i)*Math.max(1,Math.round(h/3.6))/2);
      }
      batch(m,geo.rotateY(-angle).translate(p.x,y,p.y));
    };
    batch(grass,new THREE.PlaneGeometry(4000,4000).rotateX(-Math.PI/2).translate(0,-2,0));
    const occupied = [clear];
    const trees: THREE.Matrix4[] = [], trunks: THREE.Matrix4[] = [];
    const poles: THREE.Matrix4[] = [], lights: THREE.Matrix4[] = [];
    const fixture = (p:V,y:number,w:number,h:number) => new THREE.Matrix4().makeScale(w,h,w).setPosition(p.x,y,p.y);
    const tree = (p:V) => {
      if (occupied.some(b=>b.containsPoint(p))) return;
      const r = 1.7+random()*1.48;
      trunks.push(fixture(p,0,.23,4));
      trees.push(fixture(p,1.7+r*.65,r,r*(1.1+random()*.45)));
    };
    for (const {points,tags} of parts) {
      if (points.length<3) continue;
      const bounds = new THREE.Box2().setFromPoints(points);
      if (tags.building && tags.building!=='no') {
        if (bounds.intersectsBox(clear)) continue;
        this.buildings++;
        occupied.push(bounds.expandByScalar(2));
        const height = Math.max(3,parseFloat(tags.height) || (parseFloat(tags['building:levels'] ?? tags.levels)||4)*3.6);
        batch(roof,surface(points,height));
        for (let i=0;i<points.length;i++) {
          const a=points[i], b=points[(i+1)%points.length], len=a.distanceTo(b);
          if (len<.01) continue;
          const mid=a.clone().lerp(b,.5), angle=b.clone().sub(a).angle();
          box(wall,mid,height/2-1,len,height+2,.28,angle);
          box(trim,mid,height+.32,len+.36,.78,.42,angle);
          box(trim,mid,height-.15,len+.62,.28,.72,angle);
        }
      } else if (tags.natural==='water') {
        occupied.push(bounds);
        batch(lake,surface(points,-1.79));
      } else if (tags.leisure==='track' || tags.leisure==='pitch') {
        occupied.push(bounds);
        const m=tags.leisure==='track'?track:tags.sport==='basketball'?court:field;
        batch(m,surface(points,m===track?-1.69:-1.61,true));
      }
    }
    for (const {points,tags} of parts) {
      if (tags.natural==='tree') tree(points[0]);
      if ((tags.natural==='wood'||tags.leisure==='park') && points.length>=3) {
        batch(park,surface(points,-1.93));
        const bounds=new THREE.Box2().setFromPoints(points);
        const step=tags.natural==='wood'?6:10;
        for (let x=bounds.min.x+3;x<bounds.max.x;x+=step) for(let z=bounds.min.y+3;z<bounds.max.y;z+=step) {
          const p=v(x+random()*3,z+random()*3);
          let inside=false;
          for (let i=0,j=points.length-1;i<points.length;j=i++) {
            const a=points[i], b=points[j];
            if ((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) inside=!inside;
          }
          if (inside) tree(p);
        }
      }
      if (!tags.highway) continue;
      if (tags.highway==='crossing') {
        for (let i=-4;i<=4;i++) box(paint,points[0].clone().add(v(0,i*.85)),-1.54,4,.04,.44);
        continue;
      }
      if (points.length<2) continue;
      this.roads++;
      const walk=['footway','path','cycleway'].includes(tags.highway);
      const w=parseFloat(tags.width)||(walk?3:8);
      for (let i=1;i<points.length;i++) {
        const a=points[i-1], b=points[i], mid=a.clone().lerp(b,.5), dir=b.clone().sub(a);
        const len=dir.length(), angle=dir.angle();
        if (len<.01) continue;
        dir.normalize();
        const normal=v(-dir.y,dir.x);
        box(curb,mid,-1.86,len+w,.18,w+3,angle);
        if (walk) continue;
        box(asphalt,mid,-1.73,len+w,.2,w,angle);
        for (let s=7;s<len-6;s+=8) box(paint,a.clone().addScaledVector(dir,s),-1.6,3,.04,.16,angle);
        for (const sign of [-1,1]) for(let s=9;s<len-7;s+=9) {
          const p=a.clone().addScaledVector(dir,s).addScaledVector(normal,sign*(w/2+3.6));
          if (s%36!==0) {tree(p); continue;}
          if (occupied.some(area=>area.containsPoint(p))) continue;
          poles.push(fixture(p,.7,.18,5.4));
          lights.push(fixture(p,3.6,.65,.55));
        }
      }
    }
    const instances = (geometry:THREE.BufferGeometry,m:THREE.MeshStandardMaterial,matrices:THREE.Matrix4[]) => {
      const mesh=new THREE.InstancedMesh(geometry,m,matrices.length);
      matrices.forEach((matrix,i)=>{
        mesh.setMatrixAt(i,matrix);
        mesh.setColorAt(i,new THREE.Color().setScalar(.62+random()*.54));
      });
      mesh.castShadow=true;
      this.add(mesh);
    };
    if (lights.length) {
      const lamp=material(0xffefb8);
      lamp.emissive.set(0xffc66b);
      this.transitions.push(t=>{lamp.emissiveIntensity=1.35*(1-t)});
      instances(new THREE.BoxGeometry(),asphalt,poles);
      instances(new THREE.BoxGeometry(),lamp,lights);
    }
    if (trees.length) {
      instances(new THREE.IcosahedronGeometry(1,1),material(0x438047,0x133544,.38),trees);
      instances(new THREE.CylinderGeometry(.7,1,1,6),material(0x70533b,0x112939,.42),trunks);
    }
    for (const [m,geometries] of batches) {
      if (m===wall) m.map=facadeTexture();
      if (m===track) m.map=trackTexture();
      if (m===court || m===field) m.map=pitchTexture(m===court);
      const geometry=mergeGeometries(geometries);
      geometries.forEach(g=>g.dispose());
      const mesh=new THREE.Mesh(geometry,m);
      mesh.castShadow=m===wall||m===roof||m===trim;
      mesh.receiveShadow=true;
      this.add(mesh);
      if (m===wall||m===roof||m===lake||m===track||m===court||m===field) {
        const line=new THREE.LineBasicMaterial({color:0x54dafa,transparent:true,depthWrite:false});
        const edges=new THREE.LineSegments(new THREE.EdgesGeometry(geometry,25),line);
        edges.renderOrder=1;
        this.transitions.push(t=>{edges.visible=t>.01;line.opacity=t*.62;});
        this.add(edges);
      }
    }
    this.update(0);
  }

  update(mix:number) {
    const t=THREE.MathUtils.clamp(mix,0,1);
    for (const transition of this.transitions) transition(t);
  }
}
