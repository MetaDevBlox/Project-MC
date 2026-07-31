// HUD dashboard: embeds the live viewer full-screen and overlays agent vitals,
// the current plan, and persistent physical progress. Served on its own port.

import http from 'node:http';
import { status } from './status.js';
import { isNight } from './telemetry.js';
import { getDayStats, getDeathCount, getBlocksMined } from './stats.js';
import { getActive } from './projects.js';
import { knownPlaces } from './places.js';
import { siteState } from './architecture.js';
import { getSurvivalControlState } from './survival-control.js';

const PAGE = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Project LORE — Agent Cam</title>
<style>
  :root {
    --surface: rgba(13, 15, 20, 0.85);
    --border: rgba(255, 255, 255, 0.09);
    --ink: #e8eaf0;
    --ink-2: #a7adbd;
    --ink-3: #6b7180;
    --good: #3fae6a;
    --warn: #d9a514;
    --crit: #d64545;
    --accent: #9db4e8;
    --accent-bg: rgba(122, 162, 247, 0.14);
    --track: rgba(255, 255, 255, 0.10);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #000; }
  iframe { position: fixed; inset: 0; width: 100%; height: 100%; border: 0; }
  #nightshade { position: fixed; inset: 0; z-index: 1; background: #0a0f28;
    opacity: 0; transition: opacity 3s; pointer-events: none; }
  #orbit { position: fixed; inset: 0; z-index: 2; cursor: grab; touch-action: none; }
  #orbit.dragging { cursor: grabbing; }
  .hud {
    position: fixed; top: 12px; left: 12px; width: 300px; z-index: 3;
    background: var(--surface); border: 1px solid var(--border);
    border-radius: 12px; padding: 14px 14px 12px;
    font: 13px/1.45 system-ui, "Segoe UI", sans-serif; color: var(--ink);
    backdrop-filter: blur(6px);
  }
  .hud h1 {
    margin: 0 0 10px; font-size: 12px; letter-spacing: 0.14em;
    color: var(--ink-2); font-weight: 600;
  }
  .hud h1 .dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%;
    background: var(--good); margin-right: 7px; vertical-align: 1px; }
  .hud h1 .dot.off { background: var(--crit); }
  .meter { margin-bottom: 8px; }
  .meter .row { display: flex; justify-content: space-between; font-size: 11px;
    color: var(--ink-2); margin-bottom: 3px; }
  .meter .row b { color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }
  .track { height: 6px; border-radius: 3px; background: var(--track); overflow: hidden; }
  .fill { height: 100%; border-radius: 3px; transition: width 0.5s, background 0.5s; }
  .tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin: 12px 0; }
  .tile { background: rgba(255,255,255,0.04); border: 1px solid var(--border);
    border-radius: 8px; padding: 6px 9px; }
  .tile .k { font-size: 9px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--ink-3); }
  .tile .v { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .plan { border-top: 1px solid var(--border); padding-top: 10px; }
  .chip { display: inline-block; background: var(--accent-bg); color: var(--accent);
    border-radius: 6px; padding: 2px 8px; font-size: 11px; font-weight: 600; margin-bottom: 5px; }
  .objective { font-size: 11px; color: var(--ink-2); margin-left: 4px; vertical-align: middle; }
  .monolog { margin-top: 8px; border-top: 1px solid var(--border); padding-top: 8px;
    min-height: 34px; display: flex; flex-direction: column; }
  .monolog .line { font-size: 11px; line-height: 1.4; color: var(--ink-2);
    border-left: 2px solid var(--border); padding-left: 7px; }
  .monolog .line:first-child { color: var(--ink); border-left-color: var(--accent); }
  .monolog .when { color: var(--ink-3); font-size: 9px; margin-right: 5px;
    font-variant-numeric: tabular-nums; }
  .inv { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 4px; }
  .inv span { font-size: 10px; color: var(--ink-2); background: rgba(255,255,255,0.05);
    border-radius: 5px; padding: 2px 6px; }
  .cam { margin-top: 10px; width: 100%; background: var(--accent-bg); color: var(--accent);
    border: 1px solid var(--border); border-radius: 8px; padding: 6px 0;
    font: 600 12px system-ui, sans-serif; cursor: pointer; }
  .cam:hover { background: rgba(122, 162, 247, 0.24); }
  .invpanel { display: none; margin-top: 10px; border-top: 1px solid var(--border); padding-top: 10px; }
  .invpanel.open { display: block; }
  .invpanel .k { font-size: 9px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--ink-3); margin: 6px 0 3px; }
  .slots { display: grid; grid-template-columns: repeat(9, 1fr); gap: 3px; }
  .slot { position: relative; aspect-ratio: 1; background: rgba(255,255,255,0.05);
    border: 1px solid var(--border); border-radius: 5px; display: flex;
    align-items: center; justify-content: center; font-size: 14px; overflow: hidden; }
  .slot.sel { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
  .slot .n { position: absolute; bottom: 0; right: 2px; font-size: 9px; font-weight: 700;
    color: var(--ink); text-shadow: 0 0 3px #000; }
  .slot .abbr { font-size: 8px; color: var(--ink-2); text-align: center; line-height: 1.1; }
</style>
</head>
<body>
<iframe id="cam-frame" title="agent camera"></iframe>
<div id="nightshade"></div>
<div id="orbit" title="drag to orbit the cinematic camera, scroll to zoom"></div>
<div class="hud">
  <h1><span class="dot" id="dot"></span>PROJECT LORE — AGENT CAM</h1>
  <div class="meter">
    <div class="row"><span>Health</span><b id="hpv">–</b></div>
    <div class="track"><div class="fill" id="hpf" style="width:0%"></div></div>
  </div>
  <div class="meter">
    <div class="row"><span>Food</span><b id="fdv">–</b></div>
    <div class="track"><div class="fill" id="fdf" style="width:0%;background:#c98a2e"></div></div>
  </div>
  <div class="tiles">
    <div class="tile"><div class="k">Position</div><div class="v" id="pos">–</div></div>
    <div class="tile"><div class="k">Time</div><div class="v" id="time">–</div></div>
    <div class="tile"><div class="k">Survival streak</div><div class="v" id="streak">–</div></div>
    <div class="tile"><div class="k">World days</div><div class="v" id="wdays">–</div></div>
    <div class="tile"><div class="k">Deaths</div><div class="v" id="deaths">–</div></div>
    <div class="tile" title="Blocks LORE has personally destroyed"><div class="k">Blocks mined</div><div class="v" id="blocks-mined">–</div></div>
  </div>
  <div class="plan">
    <span class="chip" id="action">booting</span>
    <span class="objective" id="goal"></span>
  </div>
  <div class="k" style="font-size:9px;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-3);margin-top:10px;">Current thought</div>
  <div class="monolog" id="monolog"><div class="line">Waiting for first plan…</div></div>
  <div class="k" style="font-size:9px;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-3);margin-top:8px;">Nearby</div>
  <div class="inv" id="nearby"></div>
  <button class="cam" id="invbtn" onclick="toggleInv()">🎒 Show inventory</button>
  <div class="invpanel" id="invpanel">
    <div class="k">Hotbar (box = held)</div>
    <div class="slots" id="hotbar"></div>
    <div class="k">Armor</div>
    <div class="slots" id="armor" style="grid-template-columns: repeat(4, 1fr) auto;"></div>
    <div class="k">Backpack</div>
    <div class="slots" id="backpack"></div>
  </div>
  <button class="cam" id="cam" onclick="toggleCam()">📷 …</button>
</div>
<script>
  // Point the camera feed at whatever host is serving this page —
  // works from localhost and from phones/other devices on the LAN.
  document.getElementById('cam-frame').src = 'http://' + location.hostname + ':3007';
  async function tick() {
    try {
      const s = await (await fetch('/status', { cache: 'no-store' })).json();
      document.getElementById('dot').className = 'dot' + (s.online ? '' : ' off');
      const hp = Math.max(0, s.health), fd = Math.max(0, s.food);
      document.getElementById('hpv').textContent = hp.toFixed(0) + ' / 20';
      const hpf = document.getElementById('hpf');
      hpf.style.width = (hp / 20 * 100) + '%';
      hpf.style.background = hp > 10 ? 'var(--good)' : hp > 5 ? 'var(--warn)' : 'var(--crit)';
      document.getElementById('fdv').textContent = fd.toFixed(0) + ' / 20';
      document.getElementById('fdf').style.width = (fd / 20 * 100) + '%';
      document.getElementById('pos').textContent = s.pos ? s.pos.x + ', ' + s.pos.y + ', ' + s.pos.z : 'respawning';
      document.getElementById('time').textContent = (s.night ? '🌙 night' : '☀️ day');
      document.getElementById('nightshade').style.opacity = s.darkness || 0;
      document.getElementById('deaths').textContent = s.deaths;
      document.getElementById('blocks-mined').textContent = Number(s.blocksMined || 0).toLocaleString();
      document.getElementById('streak').textContent = s.daysSurvived + (s.daysSurvived === 1 ? ' day' : ' days');
      document.getElementById('wdays').textContent = s.totalDays;
      if (s.plan) {
        document.getElementById('action').textContent = s.plan.action;
        // One compact line = what it's trying to do. The narration stream (what it
        // "says") lives in the single Monologue box below — no more stacked text.
        document.getElementById('goal').textContent = s.plan.goal ? '🎯 ' + s.plan.goal : '';
      }
      const mono = document.getElementById('monolog');
      mono.innerHTML = '';
      const m = s.monologue;
      if (m) {
        const line = document.createElement('div');
        line.className = 'line';
        const when = document.createElement('span');
        when.className = 'when';
        const ago = Math.max(0, Math.round((Date.now() - m.t) / 1000));
        when.textContent = ago < 60 ? ago + 's' : Math.round(ago / 60) + 'm';
        line.appendChild(when);
        line.appendChild(document.createTextNode(m.text));
        mono.appendChild(line);
      } else {
        const line = document.createElement('div');
        line.className = 'line';
        line.textContent = 'Waiting for first thought…';
        mono.appendChild(line);
      }
      const nb = document.getElementById('nearby');
      nb.innerHTML = '';
      for (const it of (s.nearby || []).slice(0, 8)) {
        const el = document.createElement('span');
        el.textContent = it;
        nb.appendChild(el);
      }
      document.getElementById('cam').textContent =
        s.camera === 'first' ? '📷 1st person — switch to cinematic' : '🎥 Cinematic follow — switch to 1st';
      if (invOpen && s.slots) {
        document.getElementById('hotbar').innerHTML =
          s.slots.hotbar.map((it, i) => slotHtml(it, i === s.slots.held)).join('');
        document.getElementById('armor').innerHTML =
          s.slots.armor.map(it => slotHtml(it, false)).join('') + slotHtml(s.slots.offhand, false);
        document.getElementById('backpack').innerHTML =
          s.slots.main.map(it => slotHtml(it, false)).join('');
      }
      document.getElementById('orbit').style.display = s.camera === 'third' ? 'block' : 'none';
    } catch (e) { document.getElementById('dot').className = 'dot off'; }
  }
  async function toggleCam() {
    await fetch('/camera?toggle=1', { method: 'POST' });
    tick();
  }
  tick();
  setInterval(tick, 2000);

  // Inventory panel
  let invOpen = false;
  function toggleInv() {
    invOpen = !invOpen;
    document.getElementById('invpanel').className = 'invpanel' + (invOpen ? ' open' : '');
    document.getElementById('invbtn').textContent = invOpen ? '🎒 Hide inventory' : '🎒 Show inventory';
  }
  const EMOJI = [
    [/sword/, '🗡️'], [/pickaxe/, '⛏️'], [/_axe/, '🪓'], [/shovel/, '🦯'], [/hoe/, '🌾'],
    [/_log|^log/, '🪵'], [/planks/, '🟧'], [/^stick$/, '🥢'], [/torch/, '🕯️'],
    [/cobblestone|^stone$|andesite|granite|diorite|deepslate/, '🪨'], [/dirt|grass_block/, '🟫'],
    [/sand/, '🟨'], [/gravel/, '⬜'], [/crafting_table/, '🛠️'], [/furnace/, '🔥'], [/chest/, '📦'],
    [/^coal|charcoal/, '⚫'], [/raw_iron|iron_ore/, '🥉'], [/iron_ingot/, '🔩'],
    [/helmet/, '🪖'], [/chestplate/, '🦺'], [/leggings/, '👖'], [/boots/, '🥾'], [/shield/, '🛡️'],
    [/bread/, '🍞'], [/apple/, '🍎'], [/beef|porkchop|mutton|chicken|rabbit/, '🍖'],
    [/carrot/, '🥕'], [/potato/, '🥔'], [/seeds/, '🌱'], [/sapling/, '🌿'], [/wool/, '🧶'],
    [/bed/, '🛏️'], [/bucket/, '🪣'], [/leather/, '🟤'], [/string/, '🧵'], [/bone/, '🦴'],
    [/arrow/, '🏹'], [/redstone/, '🔴'], [/flint/, '🌑'], [/egg/, '🥚'], [/feather/, '🪶']
  ];
  function slotHtml(item, selected) {
    const cls = 'slot' + (selected ? ' sel' : '');
    if (!item) return '<div class="' + cls + '"></div>';
    const hit = EMOJI.find(([re]) => re.test(item.name));
    const face = hit ? hit[1] : '<span class="abbr">' + item.name.replace(/_/g, ' ').slice(0, 12) + '</span>';
    const n = item.count > 1 ? '<span class="n">' + item.count + '</span>' : '';
    return '<div class="' + cls + '" title="' + item.count + 'x ' + item.name + '">' + face + n + '</div>';
  }

  // Free orbit: drag pivots the camera around the agent, wheel zooms.
  const orbit = document.getElementById('orbit');
  let dragging = false, accYaw = 0, accPitch = 0, accDist = 0, sendTimer = null;
  function queueSend() {
    if (sendTimer) return;
    sendTimer = setTimeout(() => {
      const q = '/orbit?dyaw=' + accYaw.toFixed(4) + '&dpitch=' + accPitch.toFixed(4) + '&ddist=' + accDist.toFixed(2);
      accYaw = accPitch = accDist = 0;
      sendTimer = null;
      fetch(q, { method: 'POST' }).catch(() => {});
    }, 50);
  }
  orbit.addEventListener('pointerdown', e => { dragging = true; orbit.classList.add('dragging'); orbit.setPointerCapture(e.pointerId); });
  orbit.addEventListener('pointerup', () => { dragging = false; orbit.classList.remove('dragging'); });
  orbit.addEventListener('pointermove', e => {
    if (!dragging) return;
    accYaw -= e.movementX * 0.006;
    accPitch += e.movementY * 0.006;
    queueSend();
  });
  orbit.addEventListener('wheel', e => { accDist += e.deltaY * 0.01; queueSend(); e.preventDefault(); }, { passive: false });
</script>
</body>
</html>`;

export function startDashboard(bot, port = 3008) {
    const server = http.createServer(async (req, res) => {
        if (req.url.startsWith('/orbit')) {
            const u = new URL(req.url, 'http://localhost');
            const c = status.camera;
            c.orbitYaw = (c.orbitYaw + (parseFloat(u.searchParams.get('dyaw')) || 0)) % (Math.PI * 2);
            c.orbitPitch = Math.min(1.45, Math.max(-0.15, c.orbitPitch + (parseFloat(u.searchParams.get('dpitch')) || 0)));
            c.distance = Math.min(24, Math.max(3, c.distance + (parseFloat(u.searchParams.get('ddist')) || 0)));
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        if (req.url.startsWith('/camera')) {
            status.camera.mode = status.camera.mode === 'first' ? 'third' : 'first';
            console.log(`📷 Camera switched to ${status.camera.mode}-person`);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ mode: status.camera.mode }));
            return;
        }
        if (req.url === '/status') {
            // Viewer has no lighting cycle — compute darkness from the world clock
            // so the page can tint the view through sunset, night, and sunrise.
            const tod = bot.time?.timeOfDay ?? 0;
            let darkness = 0;
            if (tod >= 12000 && tod < 13800) darkness = (tod - 12000) / 1800 * 0.55;
            else if (tod >= 13800 && tod < 22200) darkness = 0.55;
            else if (tod >= 22200) darkness = (24000 - tod) / 1800 * 0.55;
            const pos = bot.entity?.position;
            const sl = i => {
                const it = bot.inventory?.slots?.[i];
                return it ? { name: it.name, count: it.count } : null;
            };
            const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => sl(a + i));
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify({
                slots: bot.entity ? {
                    hotbar: range(36, 44),
                    main: range(9, 35),
                    armor: range(5, 8),
                    offhand: sl(45),
                    held: bot.quickBarSlot ?? 0
                } : null,
                online: !!bot.entity,
                pos: pos ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) } : null,
                health: bot.health ?? 0,
                food: bot.food ?? 0,
                night: isNight(bot),
                darkness: Math.round(darkness * 100) / 100,
                plan: status.lastPlan,
                // The audience panel is a clean, replacing monologue—not a debug
                // console. Internal history remains available in status for memory
                // and diagnostics; the HUD receives only the latest thought.
                monologue: status.monologue.at(-1) ?? null,
                project: (() => {
                    const p = getActive();
                    if (!p) return null;
                    const done = p.milestones.filter(m => m.done).length;
                    const next = p.milestones.find(m => !m.done);
                    return { title: p.title, done, total: p.milestones.length, next: next?.step ?? null };
                })(),
                placesCount: knownPlaces().length,
                construction: (() => {
                    const s = siteState();
                    return s.blueprint ? { name: s.blueprint, placed: s.placed, total: s.total } : null;
                })(),
                camera: status.camera.mode,
                nearby: bot.entity ? Object.values(bot.entities)
                    .filter(e => e !== bot.entity && e.position && bot.entity.position.distanceTo(e.position) < 24)
                    .sort((a, b) => bot.entity.position.distanceTo(a.position) - bot.entity.position.distanceTo(b.position))
                    .slice(0, 10)
                    .map(e => {
                        let label = e.name ?? e.type ?? 'unknown';
                        try {
                            const drop = e.getDroppedItem?.();
                            if (drop) label = `${drop.count}x ${drop.name} (dropped)`;
                        } catch { /* not an item */ }
                        return `${label} · ${Math.round(bot.entity.position.distanceTo(e.position))}m`;
                    }) : [],
                ...getDayStats(bot),
                deaths: getDeathCount(),
                blocksMined: getBlocksMined(),
                survivalControl: getSurvivalControlState()
            }));
            return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(PAGE);
    });
    server.on('error', err => console.error('Dashboard error:', err.message));
    server.listen(port, () => console.log(`🎛️ HUD dashboard at http://localhost:${port}`));
}
