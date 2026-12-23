import * as T from 'three';

function ring(radius:number,width:number,color:number,arc=Math.PI*2){
  const mesh=new T.Mesh(new T.RingGeometry(radius-width,radius,160,1,0,arc),
    new T.MeshBasicMaterial({color,transparent:true,depthWrite:false,blending:T.AdditiveBlending,side:T.DoubleSide}));
  mesh.rotation.x=-Math.PI/2;
  return mesh;
}

export class VisualThemeController {
  private sun=new T.DirectionalLight(0xffd7a8,1.45);
  private skyLight=new T.HemisphereLight(0xfff3e0,0x6b7280,.75);
  private fog=new T.FogExp2(0xefe1d1,.0018);
  private grid=new T.GridHelper(1800,180,0x22d3ee,0x22d3ee);
  private radar=new T.Group();
  private wave=ring(1,.017,0x22d3ee);
  private dial=ring(126,.52,0x22d3ee);
  private arc=ring(131,2,0xf59e0b,1.12);
  private dome=new T.Mesh(new T.SphereGeometry(1700,32,24),new T.MeshBasicMaterial({side:T.BackSide,vertexColors:true,fog:false,depthWrite:false}));
  private haze=new T.Color(0xefe1d1);
  private dark=new T.Color(0x09111e);
  private start=-Infinity;
  private from=0;
  private amount=0;
  private target=0;
  constructor(scene:T.Scene){
    scene.fog=this.fog;
    const {sun,grid,wave,dome}=this;
    sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);
    Object.assign(sun.shadow.camera,{left:-270,right:270,top:270,bottom:-270,far:900});
    sun.shadow.normalBias=.12;sun.shadow.bias=-.00015;
    const vertices=dome.geometry.getAttribute('position'),colors=[];
    const horizon=new T.Color(0xf6d2ae),blue=new T.Color(0x84a6c9);
    for(let i=0;i<vertices.count;i++)colors.push(...horizon.clone().lerp(blue,Math.sqrt(Math.max(0,vertices.getY(i)/1700))).toArray());
    dome.geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));dome.renderOrder=-100;
    grid.material.transparent=true;grid.material.depthWrite=false;
    wave.material.depthTest=false;wave.renderOrder=48;
    this.radar.add(grid,wave,this.dial,this.arc);
    scene.add(dome,sun,sun.target,this.skyLight,this.radar);
  }
  center(p:T.Vector3){
    this.radar.position.set(p.x,-.2,p.z);
    this.sun.target.position.set(p.x,0,p.z);
    this.sun.position.set(p.x-310,182,p.z+145);
  }
  switch(on:boolean){
    this.start=performance.now();this.from=this.amount;this.target=+on;
    this.wave.material.color.set(on?0x22d3ee:0xf59e0b);
  }
  update(now:number,eye:T.Vector3){
    const u=T.MathUtils.clamp((now-this.start)/700,0,1);
    const t=this.amount=T.MathUtils.lerp(this.from,this.target,u*u*(3-2*u));
    this.dome.position.copy(eye);
    this.dome.material.color.set(0xffffff).lerp(this.dark,t);
    this.fog.color.lerpColors(this.haze,this.dark,t);
    // 正交相机后撤仅用于容纳楼体，不应把整段后撤距离计入近景雾量。
    this.fog.density=T.MathUtils.lerp(.0018,.00095,T.MathUtils.smoothstep(eye.y,100,215));
    this.sun.intensity=1.45*(1-.94*t);this.skyLight.intensity=.75-.38*t;
    this.wave.visible=u<1;this.wave.scale.setScalar(1+380*u);this.wave.material.opacity=1-u*u;
    this.grid.visible=this.arc.visible=this.dial.visible=t>0;
    this.grid.material.opacity=.14*t;this.arc.material.opacity=.72*t;this.dial.material.opacity=.5*t;
    this.arc.rotation.z=now*.00048;
    return t;
  }
}
