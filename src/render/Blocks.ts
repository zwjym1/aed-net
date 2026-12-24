import * as THREE from "three";
import type { CampusGraph } from "../kernel/campusGraph";

const ivory = new THREE.Color(0xf4e7d0);
const limestone = new THREE.Color(0xdac7ac);
const trim = new THREE.Color(0xfff5dc);
const zinc = new THREE.Color(0x78848a);
const teal = new THREE.Color(0x08b99a);
const coral = new THREE.Color(0xfa5546);
const gold = new THREE.Color(0xffba12);

// uv 按开间和楼层计数。窗框、玻璃、窗内光共用墙面深度，远景按像素足迹淡出细线。
function facade(night: { value: number }) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, shadowSide: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.uNight = night;
    const varyings = `varying vec2 vBay; varying vec3 vBlock;`;
    shader.vertexShader = `${varyings}\nattribute vec3 block;\n` + shader.vertexShader.replace(
      "#include <begin_vertex>", "#include <begin_vertex>\nvBay = uv; vBlock = block;",
    );
    shader.fragmentShader = `${varyings}\nuniform float uNight;\n` + shader.fragmentShader.replace(
      "#include <color_fragment>", `#include <color_fragment>
      float style = vBlock.x;
      float blackout = uNight * vBlock.z;
      vec2 fw = max(fwidth(vBay), vec2(0.001));
      vec3 glow = vec3(0.0);
      if (style < -0.5) {
        glow = diffuseColor.rgb * (0.055 + 0.39 * uNight);
      } else if (style > 0.5) {
        bool dorm = style > 2.5 && style < 3.5;
        bool hall = style > 3.5;
        vec2 p = abs(fract(vBay) - vec2(0.5, 0.53));
        vec2 span = hall ? vec2(0.41,0.36) : dorm ? vec2(0.28,0.245) : vec2(0.395,0.25);
        if (style < 1.5) span = vec2(0.31,0.18);
        vec2 edge = 1.0 - smoothstep(span - fw*0.5, span + fw*0.5, p);
        vec2 pane = 1.0 - smoothstep(span-0.032-fw*0.5, span-0.032+fw*0.5, p);
        float lod = 1.0 - smoothstep(0.28, 1.1, max(fw.x,fw.y));
        float mullion = smoothstep(0.012-fw.x*0.5,0.012+fw.x*0.5,p.x);
        float glass = pane.x*pane.y*mix(1.0,mullion,lod);
        float seed = fract(52.982 * fract(dot(floor(vBay),vec2(0.06711,0.00584))+vBlock.y));
        float lit = mix(0.57, smoothstep(0.19,0.58,seed), lod);
        float mask = mix(4.0*span.x*span.y,edge.x*edge.y,lod);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.055,0.075,0.09), mask);
        diffuseColor.rgb += vec3(0.105,0.20,0.26)*glass*lod*(0.6+0.6*fract(vBay.y));
        glow = vec3(1.65,0.81,0.29)*lit*mix(mask,glass,lod)*(uNight-blackout);
      }
      diffuseColor.rgb *= 1.0 - 0.66*blackout;
      glow *= 1.0 - 0.68*blackout;`,
    ).replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += glow;");
  };
  return material;
}

export function blocks(scene: THREE.Scene, graph: CampusGraph, height: (x: number, z: number) => number) {
  const roof = new Map<string, number>();
  const nightMix = { value: 0 };
  const positions: number[] = [], colors: number[] = [], uv: number[] = [], meta: number[] = [], indices: number[] = [];
  const shade: number[] = [], opacity: number[] = [], shadeIndices: number[] = [];
  const ranges: { id: string; start: number; deckEnd: number; end: number; tint: THREE.Color; locked: boolean }[] = [];
  let seed = 0;
  function vertex(x: number, y: number, z: number, color: THREE.Color, style = 0, u = 0, v = 0) {
    positions.push(x, y, z);
    colors.push(color.r, color.g, color.b);
    uv.push(u, v);
    meta.push(style, seed, 0);
  }
  function quad() {
    const i = positions.length / 3 - 4;
    indices.push(i, i+1, i+2, i, i+2, i+3);
  }

  for (const b of graph.buildings) {
    const ring = b.footprint.map(p => new THREE.Vector2(p.x, p.y))
      .filter((p, i, points) => !p.equals(points[(i+1) % points.length]));
    if (ring.length < 3) continue;
    if (THREE.ShapeUtils.isClockWise(ring)) ring.reverse();
    const faces = THREE.ShapeUtils.triangulateShape(ring, []);
    const dorm = b.category === "dormitory";
    const hall = b.category === "sports" || b.category === "library";
    const core = b.areaM2 > 140 && (b.category !== "other" || /学院|天地书声|^C\d/.test(b.name));
    const style = !core ? 1 : hall ? 4 : dorm ? 3 : 2;
    const floorH = b.category === "sports" ? 6.8 : graph.options.floorHeightM;
    const portal = graph.nodes.get(b.portalNodeId) ?? b.centroid;
    let nearest = Infinity, doorEdge = -1, door = 0;
    let base = height(b.centroid.x, -b.centroid.y);
    const ground = ring.map(p => height(p.x, -p.y));
    const edges = ring.map((a, i) => {
      const j = (i+1) % ring.length, end = ring[j];
      const length = a.distanceTo(end);
      const dx = (end.x-a.x)/length, dz = (a.y-end.y)/length;
      const steps = Math.ceil(length / 12);
      const samples = [ground[i]];
      for (let k = 1; k < steps; k++) {
        const t = length*k/steps;
        samples.push(height(a.x+dx*t, -a.y+dz*t));
      }
      samples.push(ground[j]);
      for (const h of samples) base = Math.max(base, h);
      if (length >= 5) {
        const t = THREE.MathUtils.clamp((portal.x-a.x)*dx + (a.y-portal.y)*dz, 2.5, length-2.5);
        const dist = Math.hypot(a.x+dx*t-portal.x, -a.y+dz*t+portal.y);
        if (dist < nearest) { nearest = dist; doorEdge = i; door = t; }
      }
      return { x: a.x, z: -a.y, dx, dz, length, samples };
    });
    base += 0.28;
    const top = base + floorH*b.levels;
    roof.set(b.id, top);
    seed = (ranges.length * 0.618034) % 1;
    const start = positions.length / 3;
    for (const p of ring) vertex(p.x, top, -p.y, coral, -1);
    for (const [a,c,d] of faces) indices.push(start+a,start+c,start+d);
    const deckEnd = start + ring.length;
    const stone = dorm || !core ? limestone : ivory;
    const longest = edges.reduce((a,e) => e.length > a.length ? e : a);
    for (const [i,e] of edges.entries()) {
      const {x,z,dx,dz,length: len,samples} = e;
      // 局部坐标：沿墙、竖直、外法线。每个平面独立顶点，保留石材硬边。
      function point(t: number, y: number, out: number, c: THREE.Color) {
        vertex(x+dx*t-dz*out,y,z+dz*t+dx*out,c);
      }
      function box(l: number, r: number, low: number, high: number, back: number, front: number, c: THREE.Color) {
        function side(a: number, u: number, b: number, v: number) {
          point(a,low,u,c); point(b,low,v,c); point(b,high,v,c); point(a,high,u,c); quad();
        }
        side(l,front,r,front); side(r,front,r,back); side(r,back,l,back); side(l,back,l,front);
        point(l,high,front,c); point(r,high,front,c); point(r,high,back,c); point(l,high,back,c); quad();
        point(l,low,back,c); point(r,low,back,c); point(r,low,front,c); point(l,low,front,c); quad();
      }
      const steps = samples.length-1;
      for (let k=0; k<=steps; k++) {
        const t = len*k/steps, px = x+dx*t, pz = z+dz*t, h = samples[k];
        if (k) {
          const prev = len*(k-1)/steps;
          point(prev,samples[k-1]-1.2,0,zinc); point(t,h-1.2,0,zinc);
          point(t,base,0,limestone); point(prev,base,0,limestone); quad();
        }
        const n = shade.length/3;
        shade.push(px,h+0.07,pz, px-dz*2.6,h+0.07,pz+dx*2.6);
        opacity.push(1,1,1,0.38, 1,1,1,0);
        if (k) shadeIndices.push(n-2,n-1,n, n,n-1,n+1);
      }
      const bays = Math.max(1,Math.round(len/(hall ? 4.8 : dorm ? 3.6 : core ? 3.3 : 5)));
      const kind = len > 2.6 ? style : 0;
      vertex(x,base,z,stone,kind,0,0);
      vertex(x+dx*len,base,z+dz*len,stone,kind,bays,0);
      vertex(x+dx*len,top,z+dz*len,stone,kind,bays,b.levels);
      vertex(x,top,z,stone,kind,0,b.levels); quad();
      if (!core) continue;
      box(0,len,top-0.22,top+0.58,-0.36,0.19,trim);
      if (len > 9) {
        if (hall) {
          for (let k=1; k<bays; k++) {
            const t = k*len/bays;
            box(t-0.16,t+0.16,base+floorH,top-0.25,-0.08,0.57,trim);
          }
        } else {
          for (let f=1; f<b.levels; f++) {
            const y = base+f*floorH;
            box(0.2,len-0.2,y-0.11,y+0.13,-0.05,dorm ? 0.65 : 0.32,trim);
          }
        }
      }
      if (i === doorEdge) {
        const h = base+Math.min(3, floorH*0.81);
        const bottom = height(x+dx*door,-0 + z+dz*door)-0.25;
        box(door-1.8,door+1.8,bottom,h,-0.1,0.26,zinc);
        box(door-2.46,door+2.46,h,h+0.32,-0.08,2.4,trim);
        for (const t of [door-2,door+2]) box(t-0.16,t+0.16,bottom,h,1.64,1.96,ivory);
      }
      if (e === longest && len > 12) {
        // 凹形楼不依赖质心放机组，检查内退位置与所有边的净距。
        const t = len*0.36, cx = x+dx*t+dz*5, cz = z+dz*t-dx*5;
        let inside = false, clearance = Infinity;
        for (const edge of edges) {
          const ax = cx-edge.x, az = cz-edge.z;
          const u = THREE.MathUtils.clamp(ax*edge.dx+az*edge.dz,0,edge.length);
          clearance = Math.min(clearance,Math.hypot(ax-u*edge.dx,az-u*edge.dz));
          if ((edge.z > cz) !== (edge.z+edge.dz*edge.length > cz) && ax < az*edge.dx/edge.dz) inside = !inside;
        }
        if (inside && clearance > 3.7) {
          box(t-2.9,t+2.9,top,top+1.52,-6.5,-3.5,limestone);
          box(t-3,t+3,top+1.52,top+1.76,-6.6,-3.4,trim);
          for (const u of [t-1.45,t+1.45]) box(u-0.9,u+0.9,top+1.76,top+2.05,-5.9,-4.1,zinc);
        }
      }
    }
    ranges.push({id:b.id,start,deckEnd,end:positions.length/3,tint:coral,locked:false});
  }

  const geometry = new THREE.BufferGeometry();
  const color = new THREE.Float32BufferAttribute(colors,3).setUsage(THREE.DynamicDrawUsage);
  const block = new THREE.Float32BufferAttribute(meta,3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  geometry.setAttribute("color",color);
  geometry.setAttribute("block",block);
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry,facade(nightMix));
  mesh.name = "campus-blocks";
  mesh.castShadow = mesh.receiveShadow = true;
  const ao = new THREE.BufferGeometry();
  ao.setAttribute("position",new THREE.Float32BufferAttribute(shade,3));
  ao.setAttribute("color",new THREE.Float32BufferAttribute(opacity,4));
  ao.setIndex(shadeIndices);
  const contact = new THREE.Mesh(ao,new THREE.MeshBasicMaterial({
    color:0x312922,vertexColors:true,transparent:true,depthWrite:false,
    polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2,
  }));
  contact.name = "campus-contact-ao";
  scene.add(mesh,contact);

  function update(safe: Set<string>, locked: Set<string>, selected: string, night: number) {
    nightMix.value = night;
    let repaint = false, relight = false;
    for (const r of ranges) {
      const tint = r.id === selected ? gold : safe.has(r.id) ? teal : coral;
      if (r.tint !== tint) {
        for (let i=r.start; i<r.deckEnd; i++) color.setXYZ(i,tint.r,tint.g,tint.b);
        color.addUpdateRange(r.start*3,(r.deckEnd-r.start)*3);
        r.tint = tint;
        repaint = true;
      }
      const off = locked.has(r.id);
      if (r.locked !== off) {
        for (let i=r.start; i<r.end; i++) block.setZ(i,Number(off));
        block.addUpdateRange(r.start*3,(r.end-r.start)*3);
        r.locked = off;
        relight = true;
      }
    }
    if (repaint) color.needsUpdate = true;
    if (relight) block.needsUpdate = true;
  }
  function pick(ray: THREE.Raycaster): string | undefined {
    const vertex = ray.intersectObject(mesh,false)[0]?.face?.a;
    return vertex === undefined ? undefined : ranges.find(r => vertex < r.end)?.id;
  }
  return { update, pick, roof };
}
