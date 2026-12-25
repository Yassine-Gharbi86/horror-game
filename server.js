const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const CELL = 4;
const yard = (marks = {}) => {
  const r = [...('F' + ','.repeat(27) + 'F')];
  for (const [x, c] of Object.entries(marks)) r[x] = c;
  return r.join('');
};
const MAP = [
  '#####################' + '########',
  '#P....#.......#....1#' + '......5#',
  '#.....#.......#......' + '.......#',
  '#.....#...##........#' + '.......#',
  '###.####..##..###.###' + '###.####',
  '#.........##........#' + '.......#',
  '#.........##.........' + '.......#',
  '#.###.#########.###.#' + '.......#',
  '#...#.....M.....#...#' + '##.#####',
  '#.2.#...........#.3.#' + '.......#',
  '#...###.#####.###...#' + '...##..#',
  '#.......#...#.......#' + '.......#',
  '#.......#.4.........#' + '.....6.#',
  '#.......#...#........' + '.......#',
  '##########D##################',
  yard(),
  yard({ 3: 'T', 8: 'T', 19: 'T', 24: 'T' }),
  yard({ 2: 'a', 12: 'T', 26: 'b' }),
  yard({ 5: 'T', 21: 'T' }),
  yard({ 9: 'T', 18: 'T' }),
  yard({ 3: 'T', 14: 'c', 24: 'T' }),
  yard({ 7: 'T', 22: 'T' }),
  'FFFFFFFFFFFFFFEFFFFFFFFFFFFFF',
];

const find = (ch) => {
  const z = MAP.findIndex((r) => r.includes(ch));
  return { x: MAP[z].indexOf(ch), z };
};
const world = (c) => ({ x: c.x * CELL, z: c.z * CELL });
const cellOf = (p) => ({ x: Math.round(p.x / CELL), z: Math.round(p.z / CELL) });
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

const QUESTS = [
  ['1', 'Find the emotional support duck'],
  ['2', 'Flush the haunted toilet'],
  ['3', 'Feed the invisible cat'],
  ['4', 'Fix the fuse box with a banana'],
  ['5', 'Tuck in the possessed teddy'],
  ['6', 'Defrost the screaming chicken'],
  ['a', 'Garden: dig up grandma’s dentures'],
  ['b', 'Garden: pull the bucket out of the well'],
  ['c', 'Garden: hug the scarecrow'],
].map(([ch, name]) => ({ name, ...world(find(ch)) }));
const gardenOpen = () => true;

const spawn = world(find('P'));
const exit = world(find('E'));
const players = new Map();

// Hiding spots go on floor cells that never get furniture
const HIDES = [];
MAP.forEach((row, z) => [...row].forEach((t, x) => {
  if (t !== '.' || (x * 3 + z) % 5) return;
  const side = [[0, 1], [1, 0], [0, -1], [-1, 0]].find(([a, b]) => MAP[z + b]?.[x + a] === '#');
  if (side) HIDES.push({ x: x * CELL + side[0] * 1.3, z: z * CELL + side[1] * 1.3,
    angle: Math.atan2(side[0], side[1]), type: HIDES.length % 2 ? 'trash' : 'wardrobe' });
}));

function canSee(p) {
  const d = dist(p, monster);
  if (monster.sleep > 0 || d > 16) return false;
  for (let i = 1; i < 30; i++) { // walls block his view
    const c = cellOf({ x: monster.x + (p.x - monster.x) * i / 30, z: monster.z + (p.z - monster.z) * i / 30 });
    if ('#TF'.includes(MAP[c.z]?.[c.x] || '#')) return false;
  }
  const facing = ((p.x - monster.x) * monster.fx + (p.z - monster.z) * monster.fz) / (d || 1);
  return d < 4 || facing > 0.3;
}

function toggleHide(p) {
  if (p.down || p.grabbed || over) return;
  if (p.hidden >= 0) {
    if (monster.hunt?.id !== p.id) p.hidden = -1; // no escape once seen
    return;
  }
  const taken = new Set([...players.values()].map((o) => o.hidden));
  const i = HIDES.findIndex((spot, n) => !taken.has(n) && dist(p, spot) < 2.5);
  if (i < 0) return;
  const seen = !monster.hunt && canSee(p);
  p.hidden = i;
  p.holding = false;
  if (seen) {
    monster.hunt = { id: p.id, wait: 7 }; // seconds of staring
    broadcast({ type: 'iseeyou', id: p.id, x: monster.x, z: monster.z });
  }
}

function chase(goal, speed, dt) {
  const from = cellOf(monster), to = cellOf(goal);
  const next = from.x === to.x && from.z === to.z ? goal : world(nextStep(from, to));
  const d = dist(next, monster);
  if (d < 0.01) return;
  const step = Math.min(d, speed * dt);
  monster.fx = (next.x - monster.x) / d;
  monster.fz = (next.z - monster.z) / d;
  monster.x += monster.fx * step;
  monster.z += monster.fz * step;
}

function kill(p) {
  const d = dist(p, monster) || 1;
  monster.fx = (p.x - monster.x) / d;
  monster.fz = (p.z - monster.z) / d;
  monster.eating = Math.max(1.5, 3.5 - 0.4 * (players.size - 1)); // he stops to eat
  p.down = true;
  p.hidden = -1;
  if (crawler.victim === p.id) release(3);
  p.grabbed = false;
  broadcast({ type: 'eaten', id: p.id, x: p.x, z: p.z });
  broadcast({ type: 'toast', text: `${p.name} is being eaten!` });
}

function hunt(dt) {
  const h = monster.hunt, p = players.get(h.id);
  if (!p || p.down || p.hidden < 0) return (monster.hunt = null);
  if (h.wait > 0) { // stand still and look at the hiding spot
    h.wait -= dt;
    const spot = HIDES[p.hidden], d = dist(spot, monster) || 1;
    monster.fx = (spot.x - monster.x) / d;
    monster.fz = (spot.z - monster.z) / d;
    return;
  }
  chase(p, 20, dt);
  if (dist(p, monster) < 1.6) {
    broadcast({ type: 'open', spot: p.hidden });
    kill(p);
    monster.hunt = null;
  }
}
let quests, monster, crawler, over, nextId = 1;

function reset() {
  quests = QUESTS.map((q) => ({ ...q, progress: 0, done: false }));
  monster = { ...world(find('M')), sleep: 8, fx: 0, fz: 1, hunt: null };
  crawler = { ...world(find('6')), fx: 0, fz: 1, active: false, victim: 0, stun: 0, save: 0 };
  monster.cool = 6;
  over = null;
  for (const p of players.values()) {
    Object.assign(p, spawn, { grabbed: false, running: 0, down: false, revive: 0, holding: false, noise: 0, hidden: -1 });
    send(p.ws, { type: 'teleport', ...spawn });
  }
}

const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (msg) => players.forEach((p) => send(p.ws, msg));

// Breadth-first search: returns the next cell on the way to the goal
function nextStep(from, to) {
  const key = (c) => `${c.x},${c.z}`;
  const queue = [to];
  const parent = new Map([[key(to), to]]);
  while (queue.length) {
    const c = queue.shift();
    if (c.x === from.x && c.z === from.z) return parent.get(key(c));
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = { x: c.x + dx, z: c.z + dz };
      const tile = MAP[n.z]?.[n.x];
      if (!tile || '#TFE'.includes(tile) || (tile === 'D' && !gardenOpen()) || parent.has(key(n))) continue;
      parent.set(key(n), c);
      queue.push(n);
    }
  }
  return from;
}

const questsDone = () => quests.filter((q) => q.done).length;
const walkable = (p) => { const c = cellOf(p); return !'#TFE'.includes(MAP[c.z]?.[c.x] || '#'); };
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function moveMonster(dt, alive) {
  if (monster.sleep > 0) return (monster.sleep -= dt);
  if (monster.eating > 0) return (monster.eating -= dt);
  if (monster.hunt) return hunt(dt);
  monster.cool -= dt;
  // faster with more players and more finished quests, never faster than a sprint (6.5)
  const speed = Math.min(6.2, 3.6 + 0.12 * questsDone() + Math.min(1.2, 0.25 * (players.size - 1)) + (questsDone() >= 6 ? 0.6 : 0));

  const l = monster.lunge;
  if (l) { // screech, dash, then catch his breath
    l.t += dt;
    if (l.t > 0.5 && l.t < 1.3) {
      const next = { x: monster.x + l.dx * 11 * dt, z: monster.z + l.dz * 11 * dt };
      if (walkable(next)) Object.assign(monster, next);
    }
    if (l.t > 2.3) monster.lunge = null;
    return;
  }

  const victim = players.get(crawler.victim);
  const seen = victim ? [victim] : alive.filter((p) => !p.down && p.hidden < 0 && canSee(p));
  if (seen.length) {
    const t = seen.reduce((a, b) => (dist(a, monster) < dist(b, monster) ? a : b));
    monster.last = { x: t.x, z: t.z };
    monster.check = null;
    const d = dist(t, monster);
    if (!victim && monster.cool <= 0 && d > 3 && d < 9) {
      monster.fx = (t.x - monster.x) / d;
      monster.fz = (t.z - monster.z) / d;
      monster.lunge = { t: 0, dx: monster.fx, dz: monster.fz };
      monster.cool = 8;
      broadcast({ type: 'screech', x: monster.x, z: monster.z });
      return;
    }
    return chase(t, speed, dt);
  }

  // hearing: squeaks carry everywhere, running and working on quests only nearby
  const heard = alive.filter((p) => !p.down && p.hidden < 0 &&
    ((p.talk > 0 && dist(p, monster) < p.talkRange) || p.noise > 0 || (p.running > 0 && dist(p, monster) < 20) || (p.holding && dist(p, monster) < 15)));
  if (heard.length) {
    const t = heard.reduce((a, b) => (dist(a, monster) < dist(b, monster) ? a : b));
    monster.last = { x: t.x, z: t.z };
    monster.check = null;
  }

  if (monster.last) { // go to where he last saw or heard someone
    if (dist(monster.last, monster) > 1.5) return chase(monster.last, speed, dt);
    const near = HIDES.map((spot, i) => i).filter((i) => dist(HIDES[i], monster.last) < 9);
    monster.last = null;
    if (near.length && Math.random() < 0.5) monster.check = pick(near);
  }
  if (monster.check != null) { // search a hiding spot
    const i = monster.check;
    if (dist(HIDES[i], monster) > 1.8) return chase(HIDES[i], speed * 0.7, dt);
    monster.check = null;
    broadcast({ type: 'open', spot: i });
    const found = alive.find((p) => p.hidden === i);
    if (found) return kill(found);
  }
  if (!monster.patrol || dist(monster.patrol, monster) < 1.5) { // guard a quest or wander
    const todo = quests.filter((q) => !q.done), started = todo.filter((q) => q.progress > 0);
    monster.patrol = started.length ? pick(started) : todo.length && Math.random() < 0.6 ? pick(todo) : pick(HIDES);
  }
  chase(monster.patrol, speed * 0.75, dt);
}

function release(stun) {
  const v = players.get(crawler.victim);
  if (v) v.grabbed = false;
  Object.assign(crawler, { victim: 0, save: 0, stun });
}

// The little grabber: holds one player and calls the big one
function moveCrawler(dt, alive) {
  const c = crawler;
  if (players.size < 2) { release(0); return (c.active = false); } // nobody could save you alone
  if (monster.sleep <= 0) c.active = true;
  if (!c.active) return;
  if (c.victim) {
    const v = players.get(c.victim);
    if (!v || v.down) return release(3);
    const helping = alive.some((a) => a !== v && !a.down && !a.grabbed && a.hidden < 0 && a.holding && dist(a, c) < 3);
    c.save = helping ? c.save + dt : 0;
    if (c.save >= 3) {
      broadcast({ type: 'toast', text: `${v.name} was saved!` });
      release(5);
    }
    return;
  }
  if (c.stun > 0) return (c.stun -= dt);
  const free = alive.filter((p) => !p.down && p.hidden < 0);
  if (!free.length) return;
  const t = free.reduce((a, b) => (dist(a, c) < dist(b, c) ? a : b));
  const from = cellOf(c), to = cellOf(t);
  const next = from.x === to.x && from.z === to.z ? t : world(nextStep(from, to));
  const d = dist(next, c) || 1;
  const step = Math.min(d, 4.6 * dt);
  c.fx = (next.x - c.x) / d;
  c.fz = (next.z - c.z) / d;
  c.x += c.fx * step;
  c.z += c.fz * step;
  if (dist(t, c) < 1.1) {
    Object.assign(c, { victim: t.id, save: 0 });
    t.grabbed = true;
    t.holding = false;
    monster.last = { x: t.x, z: t.z };
    broadcast({ type: 'grab', id: t.id, x: t.x, z: t.z });
    broadcast({ type: 'toast', text: `${t.name} is grabbed! Punch it off!` });
  }
}

const DT = 0.05;
setInterval(() => {
  if (!players.size) return;
  const all = [...players.values()];
  const alive = all.filter((p) => !p.down);
  const open = quests.every((q) => q.done);

  if (!over) {
    moveMonster(DT, alive);
    moveCrawler(DT, alive);
    for (const p of alive) {
      p.noise = Math.max(0, p.noise - DT);
      p.running = Math.max(0, (p.running || 0) - DT);
      p.talk = Math.max(0, (p.talk || 0) - DT);
      if (p.hidden < 0 && !monster.hunt && !(monster.eating > 0) && monster.sleep <= 0 && dist(p, monster) < 1.3) {
        kill(p);
      }
    }
    for (const q of quests) {
      if (q.done) continue;
      const helpers = alive.filter((p) => !p.down && p.hidden < 0 && p.holding && dist(p, q) < 2.5).length;
      q.progress = helpers ? q.progress + (DT / 4) * helpers : Math.max(0, q.progress - DT / 40);
      if (q.progress >= 1) {
        q.done = true;
        broadcast({ type: 'toast', text: `Done: ${q.name}` });
        if (questsDone() === 6) {
          broadcast({ type: 'toast', text: 'IT IS FURIOUS!' });
          broadcast({ type: 'roar', x: monster.x, z: monster.z });
        }
      }
    }
    if (quests.every((q) => q.done)) over = 'win';
    else if (all.every((p) => p.down)) over = 'lose';
    if (over) setTimeout(reset, 10000);
  }

  broadcast({
    type: 'state',
    monster: { x: monster.x, z: monster.z, sleep: monster.sleep, fx: monster.fx, fz: monster.fz, stare: monster.hunt?.wait > 0, eating: monster.eating > 0 },
    players: all.map(({ id, name, x, z, ry, down, hidden, holding, grabbed }) => ({ id, name, x, z, ry, down, hidden, holding, grabbed })),
    quests,
    open,
    garden: gardenOpen(),
    crawler,
    rage: questsDone() >= 6,
    over,
  });
}, DT * 1000);

reset();

// A roar from a random floor spot every 15 to 40 seconds
function roarLater() {
  setTimeout(() => {
    const floor = MAP.flatMap((row, z) => [...row].map((t, x) => ({ t, x, z }))).filter((c) => c.t === '.');
    if (players.size && !over) broadcast({ type: 'roar', ...world(floor[Math.floor(Math.random() * floor.length)]) });
    roarLater();
  }, 15000 + Math.random() * 25000);
}
roarLater();

const server = http.createServer((req, res) => {
  if (['/assets/iseeyou.mp3', '/assets/roar.mp3', '/assets/jumpscare.mp3', '/assets/music_ambiance.mp3', '/assets/wolf_howl.mp3', '/assets/zombiesound1.mp3', '/assets/zombiesound2.mp3', '/assets/scondmonster.mp3'].includes(req.url)) {
    return fs.readFile(path.join(__dirname, req.url), (err, data) => {
      res.writeHead(err ? 404 : 200, { 'Content-Type': 'audio/mpeg' });
      res.end(err ? '' : data);
    });
  }
  fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
    res.writeHead(err ? 500 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(err ? 'index.html is missing' : data);
  });
});

new WebSocketServer({ server }).on('connection', (ws) => {
  const p = { ws, id: nextId++, name: 'Player', ...spawn, ry: 0, down: false, revive: 0, holding: false, noise: 0, lastSqueak: 0, hidden: -1 };
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'join' && !players.has(p.id)) {
      if (!players.size) reset();
      p.name = String(m.name || 'Player').slice(0, 14);
      players.set(p.id, p);
      send(ws, { type: 'welcome', id: p.id, map: MAP, cell: CELL, spawn, exit }); // hiding
      send(ws, { type: 'hides', hides: HIDES });
    } else if (m.type === 'move' && !p.down && Number.isFinite(m.x) && Number.isFinite(m.z)) {
      const now = Date.now();
      p.ry = Number(m.ry) || 0;
      p.holding = !!m.holding;
      if (!p.grabbed) {
        if (dist(p, m) / Math.max(0.03, (now - (p.at || 0)) / 1000) > 5.2) p.running = 0.6;
        Object.assign(p, { x: m.x, z: m.z });
      }
      p.at = now;
    } else if (m.type === 'hide' && players.has(p.id)) {
      toggleHide(p);
    } else if (m.type === 'voice' && players.has(p.id) && !p.voice) {
      p.voice = true;
      for (const o of players.values()) if (o !== p && o.voice) send(ws, { type: 'voice-peer', id: o.id });
    } else if (m.type === 'rtc' && players.has(p.id)) {
      const to = players.get(m.to);
      if (to) send(to.ws, { type: 'rtc', from: p.id, data: m.data });
    } else if (m.type === 'talk' && players.has(p.id) && !p.down) {
      p.talk = 0.6;
      p.talkRange = m.loud ? 30 : 12; // how far the monster hears you
      if (p.hidden >= 0 && monster && dist(p, monster) < (m.loud ? 14 : 6)) {
        monster.check = p.hidden; // he heard you inside your hiding spot
        monster.last = null;
      }
    } else if (m.type === 'squeak' && players.has(p.id) && Date.now() - p.lastSqueak > 2000) {
      p.lastSqueak = Date.now();
      p.noise = 4;
      broadcast({ type: 'squeak', x: p.x, z: p.z });
    }
  });
  ws.on('close', () => {
    players.delete(p.id);
    broadcast({ type: 'voice-left', id: p.id });
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Monster house on port ${PORT}`));