import { MinHeap } from "../core/spatialGraph";
import { choiceWeighted, createMulberry32 } from "../core/mulberry32";
import type { CampusGraph, CampusGraphEdge, CampusGraphNode, CompiledBuilding } from "../kernel/campusGraph";
import {
  buildingCategoryMap, campusEdgeToPhysicsInput, campusPhysicsV2Config, getCampusElevationMap, periodIdToTimeSlot,
} from "../kernel/campusPhysicsV2";
import {
  computeEdgePhysicsStep, simulatePathPhysicsV2, type PhysicsEdgeInput, type PhysicsV2Config,
} from "../kernel/physicsV2";
import {
  buildDemandPoints, CAMPUS_PERIODS, isCandidateAvailable, periodDemandWeight, type PeriodId,
} from "../kernel/spatiotemporalMclp";

export type Focus = "all" | "evening" | "night";
export interface DispatchSegment { grade: number; crowded: boolean; seconds: number }
export interface DispatchRow {
  seconds: number;
  legacy: number;
  site: string;
  path: CampusGraphNode[];
  segments: DispatchSegment[];
  detail: string;
}

const GOLDEN = 240;
type Arc = { edge: CampusGraphEdge; input: PhysicsEdgeInput; cost: number; crowded: boolean };
type Network = {
  config: PhysicsV2Config;
  incoming: Map<string, Arc[]>;
  crowds: CampusGraphNode[];
};
type Tree = { distance: Map<string, number>; next: Map<string, Arc> };
type Plan = { additions: string[]; relocation: string[]; curve: number[] };

export class Dispatch {
  readonly base: string[];
  sites: string[];
  private readonly buildings: Map<string, CompiledBuilding>;
  private readonly elevations: Map<string, number>;
  private readonly networks = new Map<PeriodId, Network>();
  private readonly trees = new Map<string, Tree>();
  private readonly rows = new Map<string, DispatchRow>();
  private readonly plans = new Map<Focus, Plan>();
  private blocked = new Set<CampusGraphEdge>();
  private demands?: ReturnType<typeof buildDemandPoints>;

  constructor(private readonly graph: CampusGraph) {
    this.buildings = buildingCategoryMap(graph);
    this.elevations = getCampusElevationMap(graph);
    // 分散的模拟存量；工程训练中心临水，实验室与实验楼之间隔着 3# 教学楼。
    const names = ["国家重点实验室", "2#教学楼", "工程训练中心", "文渊楼C区"];
    const indoor = graph.candidates.filter(c => c.kind === "indoor");
    const rank = (c: typeof indoor[number]) => {
      const i = names.indexOf(this.buildings.get(c.buildingId ?? "")?.name ?? "");
      return i >= 0 ? i : c.category === "teaching" ? names.length : names.length + 1;
    };
    indoor.sort((a, b) => rank(a) - rank(b));
    this.base = [];
    for (const c of indoor) {
      const node = graph.nodes.get(c.nodeId)!;
      if (this.base.every(id => {
        const n = graph.nodes.get(id)!;
        return Math.hypot(n.x - node.x, n.y - node.y) > 220;
      })) this.base.push(c.nodeId);
      if (this.base.length === 4) break;
    }
    for (const c of indoor) {
      if (this.base.length === 4) break;
      if (!this.base.includes(c.nodeId)) this.base.push(c.nodeId);
    }
    this.sites = [...this.base];
  }

  private network(p: PeriodId): Network {
    const cached = this.networks.get(p);
    if (cached) return cached;
    const config = campusPhysicsV2Config(periodIdToTimeSlot(p));
    const incoming = new Map<string, Arc[]>();
    const hotspots = new Set<CampusGraphNode>();
    for (const edge of this.graph.edges) {
      // 急救跑动不使用候梯时间不确定的电梯。去回程同路，坡度方向相反。
      if (edge.kind === "elevator" || this.blocked.has(edge)) continue;
      const input = campusEdgeToPhysicsInput(this.graph, edge, this.elevations, this.buildings, config.timeSlot);
      const out = computeEdgePhysicsStep(input, config);
      if (out.locked) continue;
      const back = computeEdgePhysicsStep({ ...input, deltaElevationM: -input.deltaElevationM }, config, { leg: "return" });
      const crowded = out.crowdCapped || out.queueDelaySec >= 1;
      if (crowded) hotspots.add(this.graph.nodes.get(edge.src)!);
      const list = incoming.get(edge.dst) ?? [];
      list.push({ edge, input, cost: out.durationSec + back.durationSec, crowded });
      incoming.set(edge.dst, list);
    }
    const result = { config, incoming, crowds: [...hotspots] };
    this.networks.set(p, result);
    return result;
  }

  // 从 AED 反向扩展；只算覆盖率时，静态往返耗时是考虑疲劳后的下界，可提前截断。
  private tree(site: string, p: PeriodId, bounded: boolean): Tree {
    const key = `${p}:${site}`;
    const cached = this.trees.get(key);
    if (cached) return cached;
    const { incoming } = this.network(p);
    const distance = new Map([[site, 0]]);
    const next = new Map<string, Arc>();
    const heap = new MinHeap<{ id: string; time: number }>((a, b) => a.time - b.time);
    heap.push({ id: site, time: 0 });
    while (heap.size) {
      const cur = heap.pop()!;
      if (cur.time !== distance.get(cur.id)) continue;
      for (const arc of incoming.get(cur.id) ?? []) {
        const src = arc.edge.src;
        const time = cur.time + arc.cost;
        if ((bounded && time > GOLDEN) || time >= (distance.get(src) ?? Infinity)) continue;
        distance.set(src, time);
        next.set(src, arc);
        heap.push({ id: src, time });
      }
    }
    const result = { distance, next };
    if (!bounded) this.trees.set(key, result);
    return result;
  }

  private route(anchor: string, site: string, tree: Tree): Arc[] {
    const arcs: Arc[] = [];
    while (anchor !== site) {
      const arc = tree.next.get(anchor)!;
      arcs.push(arc);
      anchor = arc.edge.dst;
    }
    return arcs;
  }

  private simulate(arcs: Arc[], site: string, p: PeriodId, stochasticSeed?: number) {
    const config = this.network(p).config;
    const cabinetType = this.graph.nodes.get(site)?.layer === "outdoor" ? "outdoor_24h" : "indoor_wall";
    return simulatePathPhysicsV2(arcs.map(a => a.input), stochasticSeed === undefined ? config : { ...config, stochasticSeed }, { cabinetType });
  }

  private best(anchor: string, p: PeriodId, sites: string[]) {
    const choices = sites.flatMap(site => {
      const candidate = this.graph.candidates.find(c => c.nodeId === site);
      if (!candidate || !isCandidateAvailable(candidate, p)) return [];
      const tree = this.tree(site, p, false);
      const lower = tree.distance.get(anchor);
      return lower === undefined ? [] : [{ site, tree, lower }];
    }).sort((a, b) => a.lower - b.lower);
    let winner: { site: string; arcs: Arc[]; report: ReturnType<typeof simulatePathPhysicsV2> } | undefined;
    for (const { site, tree, lower } of choices) {
      if (winner && lower >= winner.report.totalSec) break;
      const arcs = this.route(anchor, site, tree);
      const report = this.simulate(arcs, site, p);
      if (!winner || report.totalSec < winner.report.totalSec) winner = { site, arcs, report };
    }
    return winner;
  }

  row(id: string, p: PeriodId, sites = this.sites): DispatchRow {
    const key = `${id}:${p}:${sites.join(",")}`;
    const cached = this.rows.get(key);
    if (cached) return cached;
    const b = this.buildings.get(id);
    const anchor = b && b.levels >= 3 ? `${id}_f2_mid` : b?.lobbyNodeId ?? "";
    const best = this.best(anchor, p, sites);
    if (!best) {
      const detail = !b ? "无此建筑" : p === "night" ? "深夜门禁或路网阻断，未找到可达的 24h 室外 AED。" : "无可达 AED，请检查封路或站点配置。";
      return { seconds: Infinity, legacy: Infinity, site: "", path: [], segments: [], detail };
    }
    const { site, arcs, report: r } = best;
    const path = [this.graph.nodes.get(anchor)!, ...arcs.map(a => this.graph.nodes.get(a.edge.dst)!)];
    const segments = arcs.map(({ input, crowded }, i) => ({
      grade: path[i].layer === 'outdoor' && path[i+1].layer === 'outdoor' && input.lengthM > 0
        ? input.deltaElevationM / input.lengthM : 0,
      crowded: r.segments[i].crowdCapped || crowded,
      seconds: r.segments[i].durationSec,
    }));
    const legacy = simulatePathPhysicsV2(arcs.map(a => a.input), { ...this.network(p).config, profile: "legacy_v1" }, {
      cabinetType: this.graph.nodes.get(site)?.layer === "outdoor" ? "outdoor_24h" : "indoor_wall",
    }).totalSec;
    const detail = `去程 ${r.outboundRunSec.toFixed(1)}s · 取机开箱 ${r.aedGrabSec.toFixed(1)}s · 负重返程 ${r.returnRunSec.toFixed(1)}s · 贴片 ${r.patientDeploySec.toFixed(1)}s。` +
      `累计爬升 ${r.totalElevationGainM.toFixed(1)}m，Tobler 坡度修正，Fruin 拥堵瓶颈 ${r.bottleneckEdgeIds.length} 处，峰值疲劳负荷 ${r.peakFatigueLoad.toFixed(2)}。`;
    const row = { seconds: r.totalSec, legacy, site, path, segments, detail };
    this.rows.set(key, row);
    return row;
  }

  private weighted(p: PeriodId) {
    this.demands ??= buildDemandPoints(this.graph);
    const period = CAMPUS_PERIODS.find(t => t.id === p)!;
    return this.demands.map(d => ({ p, anchor: d.anchorNodeId, weight: periodDemandWeight(d, period) }))
      .filter(d => d.weight > 0);
  }

  private plan(focus: Focus): Plan {
    const cached = this.plans.get(focus);
    if (cached) return cached;
    const periods = CAMPUS_PERIODS.filter(t => focus === "all" || t.id === focus);
    const demands = periods.flatMap(t => this.weighted(t.id));
    const total = demands.reduce((n, d) => n + d.weight, 0);
    const coverage = new Map<string, number[]>();
    const candidates = [...this.graph.candidates].sort((a, b) => Number(b.kind === "outdoor") - Number(a.kind === "outdoor"));
    for (const c of candidates) {
      const covered: number[] = [];
      for (const { id: p } of periods) {
        if (!isCandidateAvailable(c, p)) continue;
        const tree = this.tree(c.nodeId, p, true);
        demands.forEach(({ p: period, anchor }, index) => {
          if (period !== p || (tree.distance.get(anchor) ?? Infinity) > GOLDEN) return;
          const arcs = this.route(anchor, c.nodeId, tree);
          if (this.simulate(arcs, c.nodeId, p).survivable240) covered.push(index);
        });
      }
      coverage.set(c.nodeId, covered);
    }
    // 加权最大覆盖的逐台边际收益；存量固定与全量搬迁分别计算，同收益优先 24h 立柱。
    const select = (fixed: string[], count: number) => {
      const selected = new Set(fixed);
      const covered = new Set(fixed.flatMap(site => coverage.get(site) ?? []));
      const picks: string[] = [], curve: number[] = [];
      for (let i = 0; i < count; i++) {
        let best = "", gain = -1;
        for (const [site, indices] of coverage) {
          if (selected.has(site)) continue;
          let score = 0;
          for (const j of indices) if (!covered.has(j)) score += demands[j].weight;
          if (score > gain) { best = site; gain = score; }
        }
        if (best) {
          selected.add(best);
          picks.push(best);
          for (const j of coverage.get(best)!) covered.add(j);
        }
        const weight = demands.reduce((n, d, j) => n + (covered.has(j) ? d.weight : 0), 0);
        curve.push(total ? 100 * (weight / total) : 0);
      }
      return { picks, curve };
    };
    const purchase = select(this.base, 10);
    const result = { additions: purchase.picks, relocation: select([], this.base.length).picks, curve: purchase.curve };
    this.plans.set(focus, result);
    return result;
  }

  curve(focus: Focus): number[] { return [...this.plan(focus).curve]; }

  optimize(add: number, focus: Focus): number[] {
    const plan = this.plan(focus);
    this.sites = add > 0 ? [...this.base, ...plan.additions.slice(0, add)] : [...plan.relocation];
    return [...plan.curve];
  }

  stress(p: PeriodId): number {
    const demands = this.weighted(p);
    if (!demands.length) return 0;
    const weights = demands.map(d => d.weight);
    const rng = createMulberry32(20260401);
    const routes = demands.map(d => this.best(d.anchor, p, this.sites));
    let hits = 0;
    for (let i = 0; i < 500; i++) {
      const route = choiceWeighted(rng, routes, weights);
      const seed = Math.floor(rng() * 0x100000000);
      if (route && this.simulate(route.arcs, route.site, p, seed).survivable240) hits++;
    }
    return hits;
  }

  close(text: string): string {
    const query = text.trim();
    const blocked = new Set<CampusGraphEdge>();
    let label = "恢复全部道路";
    if (query) {
      const landmark = this.graph.buildings.filter(b => query.includes(b.name)).sort((a, b) => b.name.length - a.name.length)[0];
      const stairs = /楼梯|梯间/.test(query);
      const gate = /门禁|入口|出口|大门|正门/.test(query);
      const side = query.match(/([东西南北])(?:侧|边|区|门|面)/)?.[1];
      const zones = /操场|运动场|球场|田径场/.test(query) ? this.graph.leisureZones : [];
      const group = /宿舍|公寓/.test(query) ? "dormitory" : /食堂/.test(query) ? "canteen" : /教学/.test(query) ? "teaching" : undefined;
      const buildings = landmark ? [landmark] : this.graph.buildings.filter(b => group && b.category === group);
      const centers = [...buildings.map(b => this.graph.nodes.get(b.portalNodeId) ?? b.centroid), ...zones.map(z => this.graph.nodes.get(z.nearestNodeId)!)];
      const direction = (x: number, y: number) => side === "西" ? x < 0 : side === "东" ? x > 0 : side === "北" ? y > 0 : side === "南" ? y < 0 : true;
      if (!stairs && !gate && !centers.length && !side) return "未识别地点，请指定建筑附近道路或楼梯，原路网未变。";
      const center = this.graph.buildings.reduce((sum, b) => ({ x: sum.x + b.centroid.x / this.graph.buildings.length, y: sum.y + b.centroid.y / this.graph.buildings.length }), { x: 0, y: 0 });
      for (const e of this.graph.edges) {
        const a = this.graph.nodes.get(e.src)!, b = this.graph.nodes.get(e.dst)!;
        const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
        if (stairs || gate) {
          if (stairs ? !e.kind.startsWith("stair_") : e.kind !== "building_portal") continue;
          const building = this.buildings.get(e.buildingId ?? "");
          if (!building || (buildings.length && !buildings.includes(building))) continue;
          if (direction(x - building.centroid.x, y - building.centroid.y)) blocked.add(e);
        } else if (e.layer === "outdoor" || e.kind === "portal_sidewalk") {
          const near = centers.length ? centers.some(c => Math.hypot(x - c.x, y - c.y) <= 65 && direction(x - c.x, y - c.y)) : direction(x - center.x, y - center.y);
          if (near) blocked.add(e);
        }
      }
      if (!blocked.size) return "未匹配到可封闭路段，原路网未变。";
      label = `已封闭 ${blocked.size} 条有向通行边`;
    }
    this.blocked = blocked;
    this.networks.clear();
    this.trees.clear();
    this.rows.clear();
    this.plans.clear();
    const count = this.graph.buildings.filter(b => this.row(b.id, "morning").seconds <= GOLDEN).length;
    return `${label}；早高峰重算后 ${count}/${this.graph.buildings.length} 栋可在 ${GOLDEN} 秒内完成施救准备。`;
  }

  crowds(p: PeriodId): CampusGraphNode[] { return [...this.network(p).crowds]; }
}
