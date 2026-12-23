import type { AedPreset } from '../types/aed';
import { presetDisplay } from '../ui/humanLabels';
import './studio.css';

const paths = {
  heart:'M20 5C17 2 14 3 12 6 9 2 6 3 4 5Q0 10 6 16L12 21 18 16Q24 10 20 5 M2 11H8L10 8 13 15 15 11H22',
  layers:'M2 7L12 2 22 7 12 12Z M2 12L12 17 22 12 M2 17L12 22 22 17',
  scan:'M3 8V4H8 M16 4H21V8 M21 16V20H16 M8 20H3V16 M2 12H22 M9 8V16 M15 8V16',
  audio:'M3 9V15H7L12 19V5L7 9Z M16 8Q20 12 16 16 M19 5Q25 12 19 19',
  mute:'M3 9V15H7L12 19V5L7 9Z M16 9L22 15 M16 15L22 9',
  play:'M7 4V20L20 12Z',
  spark:'M11 3Q11 12 2 12Q11 12 11 21Q11 12 20 12Q11 12 11 3Z M19 2V7 M16.5 4.5H21.5',
  send:'M12 19V5 M5 12L12 5 19 12',
  pin:'M5 10A7 7 0 1 1 19 10Q19 15 12 22Q5 15 5 10 M9 10H15 M12 7V13',
};
export const icon=(name:keyof typeof paths)=>`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
export function floatingHud(presets:AedPreset[]){
  document.getElementById('studio')!.innerHTML=`
    <div id="stage"></div>
    <section class="score glass">
      <div class="identity"><b>${icon('heart')}</b>AED-Net <small>黄金四分钟</small></div>
      <nav class="seg">${presets.map((p,i)=>`<button data-scene="${i}" title="${p.name}">${presetDisplay(p).title}</button>`).join('')}</nav>
      <div id="caption">真实 4 分钟救活覆盖率</div>
      <div class="number"><span id="before"></span><strong id="coverage"></strong><span id="gain"></span></div>
    </section>
    <nav class="tools glass" aria-label="场景工具">
      <div class="seg" role="group" aria-label="渲染风格"><button id="realistic" title="切换风格 (T)">实景黄昏</button><button id="tactical" title="切换风格 (T)">战术全息</button></div>
      <div class="seg" role="group" aria-label="镜头视角"><button id="god" title="全景 (1)">全景</button><button id="chase" title="第三人称 (2)">第三人称</button><button id="fpv" title="第一人称 (3)">第一人称</button></div>
      <button id="layers" title="爆炸分层 (E)">${icon('layers')}爆炸分层</button><button id="xray">${icon('scan')}X-Ray</button><button id="campus-full" title="返回全校 169 栋 3D 实景">全校 169 栋</button><button id="campus-risk" data-campus-risk-open title="真实校园路网 × 时空风险 MCLP">真实路网×时空风险</button><button id="sound" aria-label="关闭音效">${icon('audio')}</button></nav>
    <div class="legend glass"><span>≤ 180s</span><span>180–240s</span><span>超时 / 不可达</span></div>
    <aside id="drawer"></aside>
    <footer class="island">
      <div id="feedback" role="status" hidden></div><div id="monitor"></div>
      <nav class="scripts">${['揭穿 2D 假象','第一人称生死冲刺','全息夜锁推演'].map((s,i)=>`<button class="glass" data-demo="${i}">${icon('play')}${s}</button>`).join('')}</nav>
      <div class="actions glass">
        <nav class="seg"><button id="flat">2D 平面幻觉</button><button id="real">3D 真实立体</button></nav>
        <button id="optimize">${icon('pin')}<span>一键最优布点</span></button>
        <form id="command">${icon('spark')}<input aria-label="自然语言约束" maxlength="200" placeholder="输入布点指令…" autocomplete="off"><button type="button" id="add">+1 台 AED</button><button type="button" id="lock">北门上锁</button><button aria-label="应用指令" type="submit">${icon('send')}</button></form>
      </div>
    </footer>`;
}
