// 保存为 scripts/generate_aed_presets.mjs 并执行: node scripts/generate_aed_presets.mjs
import fs from 'node:fs';
import path from 'node:path';

const V_FLAT_MPS = 1.5;
const T_STAIR_UP_S = 18.0;
const T_STAIR_DOWN_S = 12.0;
const T_PREP_S = 30.0;
const T_GOLDEN_S = 240.0;
const R_PLANAR_2D_M = (T_GOLDEN_S / 2.0) * V_FLAT_MPS;
const MC_TRIALS = 500;
const MC_SEED = 20260401;

function createGraph() {
  const nodes = [];
  const adj = new Map();
  return {
    addNode(nodeId, x, y, z, weight, zone, canPlace = true) {
      nodes.push({ nodeId, x, y, z, weight, zone, canPlace });
      adj.set(nodeId, []);
    },
    addEdge(src, dst, costSec, kind, bidirectional = false, revCost = null, revKind = null) {
      adj.get(src).push({ src, dst, costSec: Number(costSec.toFixed(6)), kind });
      if (bidirectional) {
        adj.get(dst).push({
          src: dst,
          dst: src,
          costSec: Number((revCost ?? costSec).toFixed(6)),
          kind: revKind ?? kind,
        });
      }
    },
    export() {
      const edges = [];
      for (const elist of adj.values()) edges.push(...elist);
      return {
        nodes,
        edges,
        candidateNodeIds: nodes.filter((n) => n.canPlace).map((n) => n.nodeId),
      };
    },
  };
}

function buildPreset1() {
  const g = createGraph();
  const xs = [0, 25, 50, 75, 100, 125, 150];
  for (let z = 1; z <= 6; z++) {
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i];
      const nid = `TB_F${z}_X${x}`;
      const pop = z >= 2 && z <= 5 ? 26.0 : 18.0;
      g.addNode(nid, x, 0.0, z, pop, 'teaching_building', true);
      if (i > 0) g.addEdge(`TB_F${z}_X${xs[i - 1]}`, nid, 25.0 / V_FLAT_MPS, 'corridor', true);
    }
  }
  for (let z = 1; z <= 5; z++) {
    for (const sx of [0, 150]) {
      g.addEdge(`TB_F${z}_X${sx}`, `TB_F${z + 1}_X${sx}`, T_STAIR_UP_S, 'stair_up', true, T_STAIR_DOWN_S, 'stair_down');
    }
  }
  const pgXs = [0, 30, 60, 90, 120, 150];
  const pgYs = [55, 100, 145];
  for (let yi = 0; yi < pgYs.length; yi++) {
    for (let xi = 0; xi < pgXs.length; xi++) {
      const x = pgXs[xi], y = pgYs[yi];
      const nid = `PG_X${x}_Y${y}`;
      g.addNode(nid, x, y, 1, 40.0, 'playground', y === 55);
      if (xi > 0) g.addEdge(`PG_X${pgXs[xi - 1]}_Y${y}`, nid, 30.0 / V_FLAT_MPS, 'corridor', true);
      if (yi > 0) g.addEdge(`PG_X${x}_Y${pgYs[yi - 1]}`, nid, 45.0 / V_FLAT_MPS, 'corridor', true);
    }
  }
  g.addEdge('TB_F1_X150', 'PG_X150_Y55', 55.0 / V_FLAT_MPS + 15.0, 'gate', true);
  return { presetId: 'preset_1', name: '教学楼+围墙操场', budgetK: 2, baselineAeds: ['TB_F6_X75', 'TB_F1_X0'], ...g.export() };
}

function buildPreset2() {
  const g = createGraph();
  g.addNode('GATE', -70.0, 0.0, 1, 10.0, 'courtyard', true);
  const bldXs = [0.0, 90.0, 180.0];
  const dys = [-24.0, 0.0, 24.0];
  for (let bi = 1; bi <= 3; bi++) {
    const bx = bldXs[bi - 1];
    for (let z = 1; z <= 6; z++) {
      for (let ui = 0; ui < 3; ui++) {
        const nid = `B${bi}_F${z}_U${ui}`;
        g.addNode(nid, bx, dys[ui], z, z >= 2 ? 26.0 : 16.0, `building_${bi}`, ui === 1);
        if (ui > 0) g.addEdge(`B${bi}_F${z}_U${ui - 1}`, nid, 24.0 / V_FLAT_MPS, 'corridor', true);
      }
      if (z > 1) {
        g.addEdge(`B${bi}_F${z - 1}_U1`, `B${bi}_F${z}_U1`, T_STAIR_UP_S, 'stair_up', true, T_STAIR_DOWN_S, 'stair_down');
      }
    }
    if (bi === 1) g.addEdge('GATE', 'B1_F1_U1', 70.0 / V_FLAT_MPS, 'corridor', true);
    else g.addEdge(`B${bi - 1}_F1_U1`, `B${bi}_F1_U1`, 90.0 / V_FLAT_MPS, 'corridor', true);
  }
  return { presetId: 'preset_2', name: '无电梯老旧社区', budgetK: 2, baselineAeds: ['GATE', 'B3_F1_U1'], ...g.export() };
}

function buildPreset3() {
  const g = createGraph();
  const xs = [0, 30, 60, 90, 120];
  for (let z = 0; z <= 4; z++) {
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i];
      const nid = `CM_F${z}_X${x}`;
      const pop = z === 0 ? 20.0 : z === 1 || z === 2 ? 30.0 : 25.0;
      g.addNode(nid, x, 0.0, z, pop, `floor_${z}`, true);
      if (i > 0) g.addEdge(`CM_F${z}_X${xs[i - 1]}`, nid, 30.0 / V_FLAT_MPS, 'corridor', true);
    }
  }
  for (let z = 0; z <= 3; z++) {
    const extra = z === 0 ? 10.0 : 0.0;
    g.addEdge(`CM_F${z}_X120`, `CM_F${z + 1}_X120`, T_STAIR_UP_S + extra, 'stair_up', true, T_STAIR_DOWN_S + extra, 'stair_down');
  }
  return { presetId: 'preset_3', name: '晚间门禁综合体', budgetK: 2, baselineAeds: ['CM_F1_X0', 'CM_F4_X0'], ...g.export() };
}

const payload = {
  project: 'aed_net',
  kernel: 'kernel_a',
  physicsConfig: {
    vFlatMps: V_FLAT_MPS,
    tStairUpSec: T_STAIR_UP_S,
    tStairDownSec: T_STAIR_DOWN_S,
    tPrepSec: T_PREP_S,
    tGoldenSec: T_GOLDEN_S,
    rPlanar2dM: R_PLANAR_2D_M,
    mcTrials: MC_TRIALS,
    mcSeed: MC_SEED,
  },
  presets: [buildPreset1(), buildPreset2(), buildPreset3()],
};

fs.mkdirSync('data', { recursive: true });
fs.writeFileSync(path.join('data', 'aed_net_presets_payload.json'), JSON.stringify(payload, null, 2), 'utf-8');
console.log('Generated data/aed_net_presets_payload.json successfully.');
