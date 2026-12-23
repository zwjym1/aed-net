import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { createMulberry32 } from "../core/mulberry32";

// 大学路北侧两条接入道路的中线，非实测门址。
export const entrance = [116.80571, 36.55263] as const;
let atlas: THREE.CanvasTexture | undefined;
function signage() {
  if (atlas) return atlas;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const c = canvas.getContext("2d")!;
  c.fillStyle = "#bd593e";
  c.fillRect(0, 0, 512, 128);
  c.fillStyle = "#e8cfad";
  c.fillRect(0, 128, 512, 128);
  const random = createMulberry32(1948);
  for (let i = 0; i < 21000; i++) {
    c.fillStyle = random() < 0.5 ? "#50291232" : "#fff9df50";
    c.fillRect(random() * 512, 128 + random() * 128, 1.6, 1);
  }
  c.textAlign = "center";
  c.fillStyle = "#fff1c5";
  c.font = 'bold 65px "KaiTi", serif';
  c.fillText("齐鲁工业大学", 256, 75);
  c.font = "bold 19px Georgia, serif";
  c.fillText("QILU UNIVERSITY OF TECHNOLOGY", 256, 108);
  c.fillStyle = "#952b20";
  c.font = 'bold 78px "KaiTi", serif';
  c.fillText("齐鲁工业大学", 256, 219, 476);
  c.fillStyle = "#007957";
  c.fillRect(0, 256, 512, 256);
  c.fillStyle = "white";
  c.fill(new Path2D("M105 451 C-65 320 70 271 105 332 C148 271 272 327 105 451"));
  c.fillStyle = "#007957";
  c.fill(new Path2D("M111 329 L78 390 H104 L93 427 L138 369 H111 L132 329 Z"));
  c.fillStyle = "white";
  c.font = "900 128px Arial, sans-serif";
  c.fillText("AED", 350, 392);
  c.font = "bold 34px sans-serif";
  c.fillText("自动体外除颤器", 350, 449);
  atlas = new THREE.CanvasTexture(canvas);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 4;
  return atlas;
}

function assembly() {
  const solids: THREE.BufferGeometry[] = [], signs: THREE.BufferGeometry[] = [];
  function add(g: THREE.BufferGeometry, color: number) {
    const rgb = new THREE.Color(color);
    const colors = new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3);
    for (let i = 0; i < colors.count; i++) colors.setXYZ(i, rgb.r, rgb.g, rgb.b);
    g.setAttribute("color", colors);
    solids.push(g.index ? g : g.setIndex(Array.from({ length: colors.count }, (_, i) => i)));
  }
  function box(x: number, y: number, z: number, w: number, h: number, d: number, color: number) {
    add(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color);
  }
  function sign(y: number, z: number, w: number, h: number, row: number) {
    const g = new THREE.PlaneGeometry(w, h).translate(0, y, z);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - row / 4 - (1 - uv.getY(i)) * (row === 2 ? 0.5 : 0.25));
    signs.push(g);
  }
  function build(positions: THREE.Vector3[]) {
    const group = new THREE.Group();
    const body = new THREE.InstancedMesh(mergeGeometries(solids), new THREE.MeshStandardMaterial({ vertexColors: true }), positions.length);
    const labels = new THREE.InstancedMesh(mergeGeometries(signs), new THREE.MeshBasicMaterial({ map: signage(), toneMapped: false }), positions.length);
    body.castShadow = body.receiveShadow = true;
    positions.forEach((p, i) => {
      const matrix = new THREE.Matrix4().makeTranslation(p.x, p.y, p.z);
      body.setMatrixAt(i, matrix);
      labels.setMatrixAt(i, matrix);
    });
    group.add(body, labels);
    return group;
  }
  return { add, box, sign, build };
}

export function campusGate(origin: THREE.Vector3) {
  const { add, box, sign, build } = assembly();
  const cream = 0xffe6bc, brick = 0xa34733, slate = 0x394a50;
  box(0, 0.045, 3, 32, 0.08, 38, 0xaea696);
  for (const side of [-1, 1]) {
    const lane = side * 7.65;
    box(lane, 0.09, 3, 6.5, 0.02, 38, 0x727b80);
    for (const offset of [-3, 3]) box(lane + offset, 0.103, 3, 0.12, 0.006, 38, cream);
    for (let i = -3; i <= 3; i++) box(lane + i * 0.85, 0.105, 9, 0.44, 0.01, 2.7, 0xfff9e6);
    for (const edge of [4.05, 11.25, 12.35, 13.45, 14.55, 15.65]) {
      const x = side * edge;
      box(x, 0.52, 6.7, 0.18, 0.86, 0.18, slate);
      box(x, 0.84, 6.7, 0.2, 0.12, 0.2, cream);
    }
  }
  box(0, 0.06, 1, 8.6, 0.32, 12, 0x93897f);
  box(0, 0.28, 2, 8.2, 0.2, 9.6, 0x517438);
  box(0, 0.47, 4, 8, 0.34, 2, slate);
  const rock = new THREE.Shape([[-3.8,0],[-3.6,1.45],[-2.9,1.96],[-1.1,2.12],[1.8,1.94],[3.1,1.76],[3.72,1.2],[3.87,0]].map(([x,y]) => new THREE.Vector2(x,y)));
  const stone = new THREE.ExtrudeGeometry(rock, { depth: 1, bevelThickness: 0.12, bevelSize: 0.12, bevelSegments: 1 }).translate(0,0.74,3.5);
  add(stone, 0xe3bd91);
  sign(1.63, 4.63, 6.54, 1.51, 1);
  box(0, 6.35, 0, 33, 0.5, 4.8, slate);
  box(0, 6.72, 0, 34, 0.26, 5.3, cream);
  box(0, 7.18, 0, 13, 2.78, 5.5, brick);
  box(0, 8.66, 0, 13.6, 0.22, 5.9, cream);
  sign(7.18, 2.77, 10.9, 2.68, 0);
  for (const side of [-1, 1]) {
    for (const x of [3.5, 12, 15]) {
      box(side*x, 3.1, 0, 1.42, 6.2, 3.4, brick);
      box(side*x, 0.58, 0, 1.7, 1.16, 3.7, slate);
      box(side*x, 5.84, 0, 1.8, 0.52, 3.9, cream);
      for (let i=0;i<3;i++) box(side*x+(i-1)*0.39, 3.4, 1.74, 0.15, 4.35, 0.14, cream);
    }
    box(side*20, 0.65, 0, 8.8, 1.3, 0.65, brick);
    box(side*20, 1.34, 0, 8.8, 0.13, 0.78, cream);
    for(let i=0;i<23;i++) box(side*(15.8+i*0.38), 2, 0, 0.08, 1.28, 0.08, slate);
    box(side*20, 2.45, 0, 8.8, 0.1, 0.1, slate);
    for(let i=0;i<8;i++) add(new THREE.DodecahedronGeometry(0.37).scale(1,0.73,1).translate(side*(i*0.53),0.51,5.95),i%2 ? 0x729a41 : 0x477635);
  }
  return build([origin]);
}

export function cabinets(positions: THREE.Vector3[]) {
  const { box, sign, build } = assembly();
  const green = 0x00855c, white = 0xf4f5e9, steel = 0x425763;
  box(0,0.055,0,0.78,0.11,0.54,steel);
  box(0,0.88,0,0.66,1.56,0.39,white);
  box(0,0.4,0.2,0.6,0.54,0.02,green);
  box(0,0.4,0.22,0.23,0.065,0.02,white);
  box(0,0.4,0.22,0.065,0.23,0.02,white);
  box(0,1.18,0.2,0.64,0.94,0.04,green);
  sign(1.47,0.225,0.62,0.31,2);
  box(0,1.02,0.23,0.56,0.54,0.04,white);
  box(-0.03,1.03,0.253,0.42,0.4,0.012,0x214154);
  box(-0.03,1,0.263,0.33,0.25,0.016,0xffb22f);
  box(-0.03,1.15,0.265,0.14,0.06,0.018,steel);
  box(-0.03,1,0.277,0.19,0.12,0.02,white);
  box(0.22,1.04,0.28,0.035,0.26,0.065,steel);
  box(0,1.69,0,0.74,0.07,0.52,green);
  box(0,1.765,0,0.12,0.08,0.12,0xff4035);
  return build(positions);
}
