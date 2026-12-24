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
  if (p.down || over) return;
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
  monster.eating = 3.5; // he stops to eat
  p.down = true;
  p.hidden = -1;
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
let quests, monster, over, nextId = 1;

function reset() {
  quests = QUESTS.map((q) => ({ ...q, progress: 0, done: false }));
  monster = { ...world(find('M')), sleep: 8, fx: 0, fz: 1, hunt: null };
  over = null;
  for (const p of players.values()) {
    Object.assign(p, spawn, { down: false, revive: 0, holding: false, noise: 0, hidden: -1 });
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

function moveMonster(dt, alive) {
  if (monster.sleep > 0) return (monster.sleep -= dt);
  if (monster.eating > 0) return (monster.eating -= dt);
  if (monster.hunt) return hunt(dt);
  const visible = alive.filter((p) => p.hidden < 0);
  const speed = 3.3 + 0.2 * quests.filter((q) => q.done).length;
  if (!visible.length) { // everyone is hiding: wander
    if (!monster.patrol || dist(monster.patrol, monster) < 1.5) monster.patrol = HIDES[Math.floor(Math.random() * HIDES.length)];
    return chase(monster.patrol, speed * 0.6, dt);
  }
  // Squeaking makes you look much closer to the monster
  const score = (p) => dist(p, monster) - (p.noise > 0 ? 40 : 0);
  chase(visible.reduce((a, b) => (score(a) < score(b) ? a : b)), speed, dt);
}

const DT = 0.05;
setInterval(() => {
  if (!players.size) return;
  const all = [...players.values()];
  const alive = all.filter((p) => !p.down);
  const open = quests.every((q) => q.done);

  if (!over) {
    moveMonster(DT, alive);
    for (const p of alive) {
      p.noise = Math.max(0, p.noise - DT);
      if (p.hidden < 0 && !monster.hunt && !(monster.eating > 0) && monster.sleep <= 0 && dist(p, monster) < 1.3) {
        kill(p);
      }
    }
    for (const q of quests) {
      if (q.done) continue;
      const helpers = alive.filter((p) => !p.down && p.hidden < 0 && p.holding && dist(p, q) < 2.5).length;
      q.progress = helpers ? q.progress + (DT / 4) * helpers : 0;
      if (q.progress >= 1) {
        q.done = true;
        broadcast({ type: 'toast', text: `Done: ${q.name}` });
      }
    }
    if (quests.every((q) => q.done)) over = 'win';
    else if (all.every((p) => p.down)) over = 'lose';
    if (over) setTimeout(reset, 10000);
  }

  broadcast({
    type: 'state',
    monster: { x: monster.x, z: monster.z, sleep: monster.sleep, fx: monster.fx, fz: monster.fz, stare: monster.hunt?.wait > 0, eating: monster.eating > 0 },
    players: all.map(({ id, name, x, z, ry, down, hidden, holding }) => ({ id, name, x, z, ry, down, hidden, holding })),
    quests,
    open,
    garden: gardenOpen(),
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
  if (['/assets/iseeyou.mp3', '/assets/roar.mp3', '/assets/jumpscare.mp3', '/assets/music_ambiance.mp3', '/assets/wolf_howl.mp3', '/assets/zombiesound1.mp3', '/assets/zombiesound2.mp3'].includes(req.url)) {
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
      Object.assign(p, { x: m.x, z: m.z, ry: Number(m.ry) || 0, holding: !!m.holding });
    } else if (m.type === 'hide' && players.has(p.id)) {
      toggleHide(p);
    } else if (m.type === 'squeak' && players.has(p.id) && Date.now() - p.lastSqueak > 2000) {
      p.lastSqueak = Date.now();
      p.noise = 4;
      broadcast({ type: 'squeak', x: p.x, z: p.z });
    }
  });
  ws.on('close', () => players.delete(p.id));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Monster house on port ${PORT}`));