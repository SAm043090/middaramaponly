// Middara Monster AI & Activation Chain Simulator Engine
// Evaluates every monster's AI flowchart, computes exact paths/targets/skills,
// and builds an interactive Follow-Up (FU) chain queue with Solve / Break Chain support.

import { DICE_DEFS } from '../data/gameData.js?v=20261211d';
import { MONSTERS_BY_ID } from '../data/monstersDB.js?v=20261211d';

export function chebyshev(a, b) {
  return Math.max(Math.abs(a.col - b.col), Math.abs(a.row - b.row));
}

export function getFootprintCells(entity) {
  if (entity.col === null || entity.col === undefined || entity.row === null || entity.row === undefined) return [];
  const w = entity.size?.w || 1;
  const h = entity.size?.h || 1;
  const cells = [];
  for (let dc = 0; dc < w; dc++) {
    for (let dr = 0; dr < h; dr++) {
      cells.push({ col: entity.col + dc, row: entity.row + dr });
    }
  }
  return cells;
}

export function footprintDist(a, b) {
  const ca = Array.isArray(a) ? a : getFootprintCells(a);
  const cb = Array.isArray(b) ? b : getFootprintCells(b);
  if (!ca.length || !cb.length) return 999;
  let best = 999;
  for (const pa of ca) {
    for (const pb of cb) {
      const d = chebyshev(pa, pb);
      if (d < best) best = d;
    }
  }
  return best;
}

export function cellInFootprint(col, row, entity) {
  return getFootprintCells(entity).some((c) => c.col === col && c.row === row);
}

export function getElevation(col, row, board) {
  const k = `${col},${row}`;
  const lvl = board.elev ? board.elev[k] : 0;
  if (lvl) return lvl;
  return (board.elevation2 || []).includes(k) ? 2 : 1;
}

/**
 * Rulebook p.22 elevation movement: a rise of 2+ levels cannot be climbed;
 * a drop of 3+ levels is not allowed (the figure would be Defeated).
 */
export function elevationStepAllowed(fromE, toE) {
  const diff = toE - fromE;
  if (diff >= 2) return false;
  if (diff <= -3) return false;
  return true;
}

/** Rulebook LoS check: blocked by impassable terrain; simplified E2 edge check */
export function hasLoS(a, b, board) {
  const ca = getFootprintCells(a);
  const cb = getFootprintCells(b);
  const imp = new Set(board.impassable || []);
  for (const p1 of ca) {
    for (const p2 of cb) {
      if (!rayBlocked(p1, p2, imp, board)) return true;
    }
  }
  return false;
}

function rayBlocked(p1, p2, imp, board) {
  const voidSet = new Set(board.voidCells || []);
  const k1 = `${p1.col},${p1.row}`;
  const k2 = `${p2.col},${p2.row}`;
  if (imp.has(k1) || voidSet.has(k1) || imp.has(k2) || voidSet.has(k2)) return true;

  const dx = p2.col - p1.col;
  const dy = p2.row - p1.row;
  const nx = Math.abs(dx);
  const ny = Math.abs(dy);
  if (nx <= 1 && ny <= 1) {
    // Diagonal adjacent (1,1): blocked if both orthogonal corner neighbors are obstructing/void
    if (nx === 1 && ny === 1) {
      const ka = `${p1.col + dx},${p1.row}`;
      const kb = `${p1.col},${p1.row + dy}`;
      if ((imp.has(ka) || voidSet.has(ka)) && (imp.has(kb) || voidSet.has(kb))) return true;
    }
    return false;
  }

  const e1 = getElevation(p1.col, p1.row, board);
  const e2 = getElevation(p2.col, p2.row, board);
  const maxE = Math.max(e1, e2);

  const cellBlocks = (cx, cy) => {
    const k = `${cx},${cy}`;
    if (imp.has(k) || voidSet.has(k)) return true;
    const em = getElevation(cx, cy, board);
    if (e1 === e2 && em > e1) return true;
    if (e1 !== e2 && em >= maxE) return true;
    return false;
  };

  const sgnX = Math.sign(dx);
  const sgnY = Math.sign(dy);
  let x = p1.col;
  let y = p1.row;
  let ix = 0;
  let iy = 0;
  while (ix < nx || iy < ny) {
    const decision = (1 + 2 * ix) * ny - (1 + 2 * iy) * nx;
    if (decision === 0) {
      // Exact corner crossing: blocked only if both corner-adjacent squares block
      if (cellBlocks(x + sgnX, y) && cellBlocks(x, y + sgnY)) return true;
      x += sgnX;
      y += sgnY;
      ix++;
      iy++;
    } else if (decision < 0) {
      x += sgnX;
      ix++;
    } else {
      y += sgnY;
      iy++;
    }
    if (x !== p2.col || y !== p2.row) {
      if (cellBlocks(x, y)) return true;
    }
  }
  return false;
}

export function canPlaceAnchor(col, row, size, board, figures, ignoreId = null, opts = {}) {
  const cols = board.cols;
  const rows = board.rows;
  const w = size?.w || 1;
  const h = size?.h || 1;
  const voidSet = new Set(board.voidCells || []);
  const imp = new Set(board.impassable || []);
  const chasm = new Set(board.chasm || []);
  const occupied = new Set();
  if (!opts.burrowed && !opts.incorporealStop) {
    for (const f of figures) {
      if (f.id === ignoreId || f.hp <= 0 || f.col === null || f.burrowed) continue;
      for (const c of getFootprintCells(f)) {
        occupied.add(`${c.col},${c.row}`);
      }
    }
  }
  for (let dc = 0; dc < w; dc++) {
    for (let dr = 0; dr < h; dr++) {
      const cc = col + dc;
      const rr = row + dr;
      if (cc < 0 || cc >= cols || rr < 0 || rr >= rows) return false;
      const key = `${cc},${rr}`;
      if (voidSet.has(key)) return false;
      if (imp.has(key) && !opts.colossalIgnoreWalls && !opts.burrowed) return false;
      if (chasm.has(key) && !opts.flight && !opts.burrowed) return false;
      if (occupied.has(key)) return false;
    }
  }
  return true;
}

function getMoveFlags(monster, def) {
  const text = (def.passives || []).map((p) => p.effect).join(' ');
  const id = def.id || '';
  const flight = /\bFLIGHT\b/i.test(text);
  const ignoreTerrain = /not increased by Terrain|Ignores Water|Aquatic|H2O/i.test(text) || id.startsWith('cave_sickle') || id === 'whopper' || id === 'ezra_boss';
  const ignoreWater = /Water Loa|Merk Hound/i.test(def.name) || ignoreTerrain;
  const colossal = /\bCOLOSSAL\b/i.test(text);
  return { flight, ignoreTerrain, ignoreWater, colossal };
}

/** Dijkstra shortest paths for single or multi-cell monsters, keeping parent pointers for arrow drawing. */
export function computeReachableAnchors(monster, maxMove, simState) {
  const def = MONSTERS_BY_ID[monster.defId] || {};
  const flags = getMoveFlags(monster, def);
  const { board, figures } = simState;
  const cols = board.cols;
  const rows = board.rows;
  const size = monster.size || def.size || { w: 1, h: 1 };
  const voidSet = new Set(board.voidCells || []);
  const imp = new Set(board.impassable || []);
  const difficult = new Set(board.difficult || []);
  const water = new Set(board.water || []);
  const dangerous = new Set(board.dangerous || []);
  const chasm = new Set(board.chasm || []);

  const enemyOccupied = new Set();
  for (const f of figures) {
    if (f.id === monster.id || f.hp <= 0 || f.col === null || f.burrowed) continue;
    // Living opponents block pass-through unless burrowed/flight/incorporeal
    if (f.team === 'adv' && !flags.flight && !monster.burrowed) {
      for (const c of getFootprintCells(f)) enemyOccupied.add(`${c.col},${c.row}`);
    }
  }

  const startKey = `${monster.col},${monster.row}`;
  const distMap = new Map([[startKey, 0]]);
  const parentMap = new Map();
  const pq = [{ col: monster.col, row: monster.row, cost: 0 }];

  const canTraverseCells = (col, row, checkLivingBlock) => {
    for (let dc = 0; dc < size.w; dc++) {
      for (let dr = 0; dr < size.h; dr++) {
        const cc = col + dc;
        const rr = row + dr;
        if (cc < 0 || cc >= cols || rr < 0 || rr >= rows) return false;
        const k = `${cc},${rr}`;
        if (voidSet.has(k)) return false;
        if (imp.has(k) && !monster.burrowed) return false;
        if (chasm.has(k) && !flags.flight && !monster.burrowed) return false;
        if (checkLivingBlock && enemyOccupied.has(k)) return false;
      }
    }
    return true;
  };
  const canTraverseAnchor = (col, row) => canTraverseCells(col, row, true);

  while (pq.length > 0) {
    pq.sort((a, b) => a.cost - b.cost);
    const cur = pq.shift();
    const ck = `${cur.col},${cur.row}`;
    if (cur.cost > (distMap.get(ck) ?? 999)) continue;

    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [dc, dr] of dirs) {
      const nc = cur.col + dc;
      const nr = cur.row + dr;
      if (!canTraverseAnchor(nc, nr)) continue;
      if (!flags.flight && !monster.burrowed
        && !elevationStepAllowed(getElevation(cur.col, cur.row, board), getElevation(nc, nr, board))) continue;

      let stepCost = 1;
      if (!flags.flight && !monster.burrowed && !flags.ignoreTerrain) {
        let extra = 0;
        for (let ox = 0; ox < size.w; ox++) {
          for (let oy = 0; oy < size.h; oy++) {
            const tk = `${nc + ox},${nr + oy}`;
            if (difficult.has(tk)) extra = Math.max(extra, 1);
            if (water.has(tk) && !flags.ignoreWater) extra = Math.max(extra, 1);
            if (dangerous.has(tk)) extra = Math.max(extra, 1);
          }
        }
        stepCost += extra;
      }
      const nextCost = cur.cost + stepCost;
      if (nextCost > maxMove) continue;
      const nk = `${nc},${nr}`;
      if (nextCost < (distMap.get(nk) ?? 999)) {
        distMap.set(nk, nextCost);
        parentMap.set(nk, ck);
        pq.push({ col: nc, row: nr, cost: nextCost });
      }
    }
  }

  // Filter stoppable anchors (cannot end on top of an ally/figure)
  const validStops = new Map();
  for (const [k, cost] of distMap.entries()) {
    const [col, row] = k.split(',').map(Number);
    if (canPlaceAnchor(col, row, size, board, figures, monster.id, { flight: flags.flight, burrowed: monster.burrowed })) {
      validStops.set(k, { col, row, cost });
    }
  }

  const getPath = (destCol, destRow) => {
    const path = [];
    let cur = `${destCol},${destRow}`;
    let guard = 0;
    while (cur && guard++ < 60) {
      const [c, r] = cur.split(',').map(Number);
      path.unshift({ col: c, row: r });
      if (cur === startKey) break;
      cur = parentMap.get(cur);
    }
    return path;
  };

  return { validStops, getPath };
}

function getOpponents(simState) {
  return simState.figures.filter((f) => f.team === 'adv' && f.hp > 0 && f.col !== null);
}

function getAllies(monster, simState) {
  return simState.figures.filter((f) => f.team === 'monster' && f.id !== monster.id && f.hp > 0 && f.col !== null);
}

function getDieExpected(dieKey) {
  const d = DICE_DEFS[dieKey];
  if (!d) return 3;
  return d.faces.reduce((s, f) => s + (f.atk || 0), 0) / d.faces.length;
}

function bestConvictionScore(fig) {
  return (fig.conviction || ['white']).reduce((s, d) => s + getDieExpected(d), 0);
}

function bestCastingScore(fig) {
  return (fig.casting || []).reduce((s, d) => s + getDieExpected(d), 0);
}

function getDamageTaken(fig) {
  return Math.max(0, (fig.maxHp || 12) - (fig.hp || 0));
}

function isFlankedBy(attackerCells, target, allies) {
  // Flanked if an ally is adjacent/on opposite vector of target
  for (const ally of allies) {
    if (footprintDist(ally, target) > 1) continue;
    for (const ac of attackerCells) {
      for (const lc of getFootprintCells(ally)) {
        const dx1 = ac.col - target.col;
        const dy1 = ac.row - target.row;
        const dx2 = lc.col - target.col;
        const dy2 = lc.row - target.row;
        if (dx1 * dx2 + dy1 * dy2 < 0) return true;
      }
    }
  }
  return false;
}

function pickTarget(candidates, mode, monster, simState, def) {
  if (!candidates.length) return { target: null, reason: 'No valid targets' };
  const allies = getAllies(monster, simState);
  const scored = candidates.map((opp) => {
    const dist = footprintDist(monster, opp);
    const dmg = getDamageTaken(opp);
    const conv = bestConvictionScore(opp);
    const cast = bestCastingScore(opp);
    const armor = opp.armor || 0;
    const defense = opp.defense || 7;
    const fx = (opp.effects || []).length;
    const hasPriority = (opp.effects || []).includes('Priority Target') ? 1 : 0;
    const hasDarkness = (opp.effects || []).includes('Darkness') ? 1 : 0;
    const hasWilt = (opp.effects || []).includes('Wilt') ? 1 : 0;
    const hasParalyze = (opp.effects || []).includes('Paralyze') ? 1 : 0;
    const flanked = isFlankedBy(getFootprintCells(monster), opp, allies) ? 1 : 0;
    return { opp, dist, dmg, conv, cast, armor, defense, fx, hasPriority, hasDarkness, hasWilt, hasParalyze, flanked };
  });

  let label = 'Nearest';
  scored.sort((a, b) => {
    switch (mode) {
      case 'most_damage':
      case 'adjacent_most_damage':
        label = 'Most Damage';
        return b.dmg - a.dmg || a.dist - b.dist;
      case 'farthest':
      case 'farthest_los':
      case 'farthest_reachable':
        label = 'Farthest';
        return b.dist - a.dist || b.dmg - a.dmg;
      case 'farthest_not_heavy':
        label = 'Farthest non-Heavy';
        return ((a.opp.effects || []).includes('Heavy') ? 1 : 0) - ((b.opp.effects || []).includes('Heavy') ? 1 : 0) || b.dist - a.dist;
      case 'lowest_conviction':
        label = 'Lowest Conviction';
        return a.conv - b.conv || a.dist - b.dist;
      case 'highest_conviction':
        label = 'Highest Conviction';
        return b.conv - a.conv || a.dist - b.dist;
      case 'lowest_conviction_without_darkness':
        label = 'Lowest Conviction (No Darkness)';
        return a.hasDarkness - b.hasDarkness || a.conv - b.conv;
      case 'lowest_conviction_without_paralyze':
        label = 'Lowest Conviction (No Paralyze)';
        return a.hasParalyze - b.hasParalyze || a.conv - b.conv;
      case 'with_darkness':
        label = 'Has Darkness';
        return b.hasDarkness - a.hasDarkness || a.dist - b.dist;
      case 'darkness_else_most_damage':
      case 'darkness_else_nearest':
        label = 'Darkness Priority';
        return b.hasDarkness - a.hasDarkness || b.dmg - a.dmg || a.dist - b.dist;
      case 'without_wilt':
        label = 'Without Wilt';
        return a.hasWilt - b.hasWilt || a.conv - b.conv;
      case 'lowest_armor':
        label = 'Lowest Armor';
        return a.armor - b.armor || a.dist - b.dist;
      case 'highest_armor':
        label = 'Highest Armor';
        return b.armor - a.armor || a.dist - b.dist;
      case 'highest_defense':
        label = 'Highest Defense';
        return b.defense - a.defense || a.dist - b.dist;
      case 'best_casting':
      case 'best_casting_then_nearest':
        label = 'Best Casting Upgrade';
        return b.cast - a.cast || a.dist - b.dist;
      case 'most_effects':
        label = 'Most Effects';
        return b.fx - a.fx || b.dmg - a.dmg;
      case 'priority_target':
        label = 'Priority Target';
        return b.hasPriority - a.hasPriority || a.dist - b.dist;
      case 'flanked':
      case 'flanked_else_farthest':
        label = 'Flanked Priority';
        return b.flanked - a.flanked || b.dist - a.dist;
      case 'second_nearest':
        label = '2nd Nearest';
        return a.dist - b.dist;
      default:
        label = 'Nearest';
        return a.dist - b.dist || b.dmg - a.dmg;
    }
  });

  if (mode === 'second_nearest' && scored.length > 1) {
    return { target: scored[1].opp, reason: `${label} (dist ${scored[1].dist})` };
  }
  const top = scored[0];
  return { target: top.opp, reason: `${label} (dist ${top.dist}, dmg ${top.dmg})` };
}

function getEffectiveMovement(monster, def, simState, bonusMove = 0, fixedMove = null) {
  if (fixedMove !== null && fixedMove !== undefined) return fixedMove;
  let mv = monster.movement ?? def.stats.movement ?? 4;
  // Merk Hound Aquatic bonus
  if ((def.id || '').startsWith('merk_hound')) {
    const water = new Set(simState.board.water || []);
    if (getFootprintCells(monster).some((c) => water.has(`${c.col},${c.row}`))) mv += 2;
  }
  return mv + (bonusMove || 0);
}

/** Plan a move destination & path for a move action */
function planMoveAction(monster, def, act, simState, context) {
  const mv = (act.spaces !== undefined && act.spaces !== null)
    ? act.spaces
    : getEffectiveMovement(monster, def, simState, act.bonusMove, act.fixedMove);
  const size = monster.size || def.size || { w: 1, h: 1 };
  const opps = getOpponents(simState);
  const allies = getAllies(monster, simState);
  const { validStops, getPath } = computeReachableAnchors(monster, mv, simState);
  const stops = [...validStops.values()];

  const anchorDistTo = (stop, entity) => {
    const cells = [];
    for (let dc = 0; dc < size.w; dc++) for (let dr = 0; dr < size.h; dr++) cells.push({ col: stop.col + dc, row: stop.row + dr });
    return footprintDist(cells, entity);
  };

  let chosen = { col: monster.col, row: monster.row, cost: 0 };
  let targetRef = null;
  let moveNote = '';

  if (act.type === 'move_farther_from_target') {
    const lastTarget = context?.lastTargetId ? opps.find((o) => o.id === context.lastTargetId) : null;
    if (lastTarget && stops.length) {
      targetRef = lastTarget;
      stops.sort((a, b) => {
        const dA = anchorDistTo(a, lastTarget);
        const dB = anchorDistTo(b, lastTarget);
        if (dB !== dA) return dB - dA;
        const minA = Math.min(...opps.map((o) => anchorDistTo(a, o)));
        const minB = Math.min(...opps.map((o) => anchorDistTo(b, o)));
        return minB - minA || a.cost - b.cost;
      });
      chosen = stops[0];
      moveNote = `Up to ${mv} spaces farther from ${lastTarget.name}`;
    } else if (opps.length && stops.length) {
      stops.sort((a, b) => {
        const minA = Math.min(...opps.map((o) => anchorDistTo(a, o)));
        const minB = Math.min(...opps.map((o) => anchorDistTo(b, o)));
        return minB - minA || a.cost - b.cost;
      });
      chosen = stops[0];
      moveNote = `Up to ${mv} spaces farther from opponents`;
    }
  } else if (act.type === 'move_farthest') {
    const refOpps = act.target === 'priority_target' ? [pickTarget(opps, 'priority_target', monster, simState, def).target].filter(Boolean) : opps;
    if (refOpps.length && stops.length) {
      stops.sort((a, b) => {
        const minA = Math.min(...refOpps.map((o) => anchorDistTo(a, o)));
        const minB = Math.min(...refOpps.map((o) => anchorDistTo(b, o)));
        return minB - minA || a.cost - b.cost;
      });
      chosen = stops[0];
      moveNote = 'Farthest safe position from opponents';
    }
  } else if (act.type === 'move_farther_staying_within_reach') {
    const reach = act.reach || 3;
    const adj = opps.filter((o) => footprintDist(monster, o) <= 1);
    const tgt = adj[0] || opps[0];
    if (tgt) {
      targetRef = tgt;
      const valid = stops.filter((s) => s.cost <= (act.spaces || 2) && anchorDistTo(s, tgt) <= reach);
      valid.sort((a, b) => anchorDistTo(b, tgt) - anchorDistTo(a, tgt) || a.cost - b.cost);
      if (valid.length) chosen = valid[0];
      moveNote = `Move back staying within Reach ${reach} of ${tgt.name}`;
    }
  } else if (act.type === 'move_adjacent_most') {
    if (opps.length && stops.length) {
      stops.sort((a, b) => {
        const cA = opps.filter((o) => anchorDistTo(a, o) <= 1).length;
        const cB = opps.filter((o) => anchorDistTo(b, o) <= 1).length;
        return cB - cA || a.cost - b.cost;
      });
      chosen = stops[0];
      moveNote = 'Maximize adjacent opponents';
    }
  } else if (act.type === 'move_to_range_most') {
    const r = act.range || 2;
    if (opps.length && stops.length) {
      stops.sort((a, b) => {
        const cA = opps.filter((o) => anchorDistTo(a, o) <= r).length;
        const cB = opps.filter((o) => anchorDistTo(b, o) <= r).length;
        return cB - cA || a.cost - b.cost;
      });
      chosen = stops[0];
      moveNote = `Maximize opponents within Range/Reach ${r}`;
    }
  } else if (act.type === 'move_to_flank' || act.target === 'flank_farthest_else_farthest') {
    const range = act.range || 1;
    let bestStop = null;
    let bestTgt = null;
    for (const o of opps.slice().sort((x, y) => footprintDist(monster, y) - footprintDist(monster, x))) {
      const candidates = stops.filter((s) => anchorDistTo(s, o) <= range);
      const flankStop = candidates.find((s) => {
        const cells = [];
        for (let dc = 0; dc < size.w; dc++) for (let dr = 0; dr < size.h; dr++) cells.push({ col: s.col + dc, row: s.row + dr });
        return isFlankedBy(cells, o, allies);
      });
      if (flankStop) {
        bestStop = flankStop;
        bestTgt = o;
        break;
      }
    }
    if (bestStop) {
      chosen = bestStop;
      targetRef = bestTgt;
      moveNote = `Flank ${bestTgt.name}`;
    } else if (opps.length) {
      const { target } = pickTarget(opps, 'farthest', monster, simState, def);
      targetRef = target;
      const inRng = stops.filter((s) => anchorDistTo(s, target) <= range).sort((a, b) => a.cost - b.cost);
      if (inRng.length) chosen = inRng[0];
      moveNote = `Move within Reach ${range} of ${target.name}`;
    }
  } else if (act.type === 'move_toward_ally') {
    if (allies.length && stops.length) {
      const aTgt = act.target === 'farthest'
        ? allies.slice().sort((a, b) => footprintDist(monster, b) - footprintDist(monster, a))[0]
        : allies.slice().sort((a, b) => footprintDist(monster, a) - footprintDist(monster, b))[0];
      targetRef = aTgt;
      stops.sort((a, b) => anchorDistTo(a, aTgt) - anchorDistTo(b, aTgt) || a.cost - b.cost);
      chosen = stops[0];
      moveNote = `Move toward ally ${aTgt.name}`;
    } else if (act.fallbackOpponent && opps.length) {
      const { target } = pickTarget(opps, 'nearest', monster, simState, def);
      targetRef = target;
      stops.sort((a, b) => anchorDistTo(a, target) - anchorDistTo(b, target) || a.cost - b.cost);
      if (stops.length) chosen = stops[0];
      moveNote = `No allies in melee -> Move toward ${target.name}`;
    }
  } else if (act.type === 'move_toward_token' || act.type === 'move_toward_exit') {
    const pts = act.type === 'move_toward_exit'
      ? (simState.board.exit || []).map((k) => { const [col, row] = k.split(',').map(Number); return { col, row, name: 'Blue Exit' }; })
      : (simState.board.tokens || []).filter((t) => t.type === act.tokenType).map((t) => ({ col: t.col, row: t.row, name: t.type }));
    if (pts.length && stops.length) {
      const pt = pts[0];
      stops.sort((a, b) => anchorDistTo(a, [pt]) - anchorDistTo(b, [pt]) || a.cost - b.cost);
      chosen = stops[0];
      moveNote = `Move toward ${pt.name} at (${pt.col},${pt.row})`;
    }
  } else if (act.type === 'move_through_to_edge') {
    const adj = opps.filter((o) => footprintDist(monster, o) <= 1);
    if (adj.length) {
      const t = adj[0];
      targetRef = t;
      const dc = Math.sign(t.col - monster.col);
      const dr = Math.sign(t.row - monster.row);
      let c = monster.col;
      let r = monster.row;
      let steps = 0;
      const voidSet = new Set(simState.board.voidCells || []);
      const imp = new Set(simState.board.impassable || []);
      let best = { col: c, row: r };
      while (steps < mv) {
        const nc = c + dc;
        const nr = r + dr;
        if (nc < 0 || nc >= simState.board.cols || nr < 0 || nr >= simState.board.rows) break;
        if (voidSet.has(`${nc},${nr}`) || imp.has(`${nc},${nr}`)) break;
        c = nc; r = nr; steps++;
        if (canPlaceAnchor(c, r, size, simState.board, simState.figures, monster.id)) best = { col: c, row: r };
      }
      chosen = { ...best, cost: steps };
      moveNote = `Charge through ${t.name} toward board edge`;
    }
  } else if (opps.length && stops.length) {
    // move_adjacent, move_to_range, move_toward
    const rangeGoal = act.type === 'move_adjacent' ? 1 : (act.range || 1);
    let { target, reason } = pickTarget(opps, act.target || 'nearest', monster, simState, def);
    if (act.type === 'move_to_range' && act.target === 'farthest') {
      // Pick farthest opponent reachable within range + LoS
      const reachableOpps = opps.filter((o) => stops.some((s) => anchorDistTo(s, o) <= rangeGoal && hasLoS({ col: s.col, row: s.row, size }, o, simState.board)));
      if (reachableOpps.length) {
        reachableOpps.sort((a, b) => footprintDist(monster, b) - footprintDist(monster, a));
        target = reachableOpps[0];
        reason = `Farthest within Move+Range ${rangeGoal} & LoS`;
      }
    }
    targetRef = target;
    if (act.type === 'move_to_range' || act.type === 'move_adjacent') {
      const satisfying = stops.filter((s) => anchorDistTo(s, target) <= rangeGoal && (act.type === 'move_adjacent' || hasLoS({ col: s.col, row: s.row, size }, target, simState.board)));
      if (satisfying.length) {
        // For ranged moves, prefer minimum steps (shortest move to get within Range R); for adjacent, minimize cost
        satisfying.sort((a, b) => a.cost - b.cost || anchorDistTo(b, target) - anchorDistTo(a, target));
        chosen = satisfying[0];
      } else {
        stops.sort((a, b) => anchorDistTo(a, target) - anchorDistTo(b, target) || a.cost - b.cost);
        chosen = stops[0];
      }
      moveNote = `Target: ${target.name} (${reason})`;
    } else {
      stops.sort((a, b) => anchorDistTo(a, target) - anchorDistTo(b, target) || a.cost - b.cost);
      chosen = stops[0];
      moveNote = `Advance toward ${target.name} (${reason})`;
    }
  }

  return {
    from: { col: monster.col, row: monster.row },
    to: { col: chosen.col, row: chosen.row },
    cost: chosen.cost,
    path: getPath(chosen.col, chosen.row),
    targetRef,
    moveNote,
  };
}

/** Check whether a branch's condition holds in the current simState */
function evaluateBranchCondition(branch, monster, def, simState) {
  const opps = getOpponents(simState);
  const allies = getAllies(monster, simState);
  const soi = branch.soi || def.soi || monster.soi || 5;
  const mv = getEffectiveMovement(monster, def, simState);
  const tokens = simState.board.tokens || [];

  switch (branch.condition) {
    case 'opponent_adjacent':
      return opps.some((o) => footprintDist(monster, o) <= 1);
    case 'no_opponent_adjacent':
      return !opps.some((o) => footprintDist(monster, o) <= 1);
    case 'more_than_one_opponent_adjacent':
      return opps.filter((o) => footprintDist(monster, o) <= 1).length > 1;
    case 'opponent_within_reach':
      return opps.some((o) => footprintDist(monster, o) <= (branch.reach || 2));
    case 'opponent_within_range':
      return opps.some((o) => footprintDist(monster, o) <= (branch.range || 4) && hasLoS(monster, o, simState.board));
    case 'non_adjacent_opponent_within_range':
      return opps.some((o) => {
        const d = footprintDist(monster, o);
        return d > 1 && d <= (branch.range || 8) && hasLoS(monster, o, simState.board);
      });
    case 'opponent_within_soi':
      return opps.some((o) => footprintDist(monster, o) <= soi && hasLoS(monster, o, simState.board));
    case 'opponent_within_soi_unburrowed':
      return !monster.burrowed && opps.some((o) => footprintDist(monster, o) <= soi && hasLoS(monster, o, simState.board));
    case 'opponent_within_soi_and_damaged_10':
      return getDamageTaken(monster) >= 10 && opps.some((o) => footprintDist(monster, o) <= soi && hasLoS(monster, o, simState.board));
    case 'opponent_within_soi_once':
      return opps.some((o) => footprintDist(monster, o) <= soi && hasLoS(monster, o, simState.board));
    case 'opponent_within_los_once':
    case 'opponent_within_los':
      return opps.some((o) => hasLoS(monster, o, simState.board));
    case 'opponent_within_los_damaged_90':
      return getDamageTaken(monster) >= 90 && opps.some((o) => hasLoS(monster, o, simState.board));
    case 'two_opponents_soi_damaged_15':
      return getDamageTaken(monster) >= 15 && opps.filter((o) => footprintDist(monster, o) <= soi && hasLoS(monster, o, simState.board)).length >= 2;
    case 'more_than_one_opponent_soi':
      return opps.filter((o) => footprintDist(monster, o) <= soi && hasLoS(monster, o, simState.board)).length > 1;
    case 'opponent_on_board':
      return opps.length > 0;
    case 'has_damage':
      return monster.hp < monster.maxHp;
    case 'ally_within_soi':
      return allies.some((a) => footprintDist(monster, a) <= soi);
    case 'ally_damaged_in_soi':
      return allies.some((a) => footprintDist(monster, a) <= soi && a.hp < a.maxHp);
    case 'ally_within_soi_without_barrier':
      return allies.some((a) => footprintDist(monster, a) <= soi && !(a.effects || []).includes('Barrier'));
    case 'ally_and_opponent_within_soi':
      return allies.some((a) => footprintDist(monster, a) <= soi) && opps.some((o) => footprintDist(monster, o) <= soi);
    case 'opponent_adjacent_to_ally_soi':
      return allies.some((a) => footprintDist(monster, a) <= soi && opps.some((o) => footprintDist(a, o) <= 1));
    case 'figure_within_soi_with_effect':
      return [...allies, ...opps].some((f) => footprintDist(monster, f) <= soi && (f.effects || []).length > 0);
    case 'opponent_adjacent_and_ally_within':
      return opps.some((o) => footprintDist(monster, o) <= 1) && allies.some((a) => footprintDist(monster, a) <= (branch.range || 6));
    case 'flanking_opponent':
      return opps.some((o) => footprintDist(monster, o) <= (branch.reach || 2) && isFlankedBy(getFootprintCells(monster), o, allies));
    case 'can_move_toward_opponent': {
      if (!opps.length) return false;
      const { validStops } = computeReachableAnchors(monster, mv, simState);
      return validStops.size > 1;
    }
    case 'can_move_toward_ally':
      return allies.length > 0;
    case 'can_move_adjacent':
    case 'can_move_and_melee_attack':
    case 'can_move_and_reach_attack':
    case 'can_move_and_ranged_attack':
    case 'can_move_and_attack_multiple':
    case 'can_move_and_flank': {
      if (!opps.length) return false;
      const rng = branch.reach || branch.range || 1;
      const { validStops } = computeReachableAnchors(monster, mv, simState);
      const stops = [...validStops.values()];
      const size = monster.size || def.size || { w: 1, h: 1 };
      const anchorDist = (s, o) => {
        const c = [];
        for (let dc = 0; dc < size.w; dc++) for (let dr = 0; dr < size.h; dr++) c.push({ col: s.col + dc, row: s.row + dr });
        return footprintDist(c, o);
      };
      if (branch.condition === 'can_move_and_attack_multiple') {
        return stops.some((s) => opps.filter((o) => anchorDist(s, o) <= 1).length >= 2);
      }
      if (branch.condition === 'can_move_and_flank') {
        return stops.some((s) => opps.some((o) => anchorDist(s, o) <= 1 && isFlankedBy([{ col: s.col, row: s.row }], o, allies)));
      }
      const needLoS = branch.condition === 'can_move_and_ranged_attack' || branch.condition === 'can_move_and_reach_attack';
      return stops.some((s) => opps.some((o) => anchorDist(s, o) <= rng && (!needLoS || hasLoS({ col: s.col, row: s.row, size }, o, simState.board))));
    }
    case 'token_on_board':
      return tokens.some((t) => t.type === branch.tokenType);
    case 'opponent_on_token':
      return opps.some((o) => tokens.some((t) => t.type === branch.tokenType && cellInFootprint(t.col, t.row, o)));
    case 'opponent_adjacent_to_token':
      return tokens.some((t) => t.type === branch.tokenType && opps.some((o) => footprintDist([t], o) <= 1));
    case 'opponent_within_range_self_or_token':
      return opps.some((o) => footprintDist(monster, o) <= (branch.range || 6) || tokens.some((t) => t.type === branch.tokenType && footprintDist([t], o) <= (branch.range || 6)));
    case 'is_burrowed':
      return Boolean(monster.burrowed);
    case 'is_burrowed_and_under_opponent':
      return Boolean(monster.burrowed && opps.some((o) => footprintDist(monster, o) === 0));
    case 'not_burrowed':
      return !monster.burrowed;
    case 'unoccupied_objective_token':
      return tokens.some((t) => t.type.startsWith('Obj') && !simState.figures.some((f) => f.hp > 0 && cellInFootprint(t.col, t.row, f)));
    case 'ally_on_board':
      return allies.some((a) => a.defId === branch.allyId);
    case 'summoner_half_hp':
      return allies.some((a) => getDamageTaken(a) >= (a.maxHp || 30) / 2);
    case 'ally_echo_adjacent_opponent': {
      const echo = allies.find((a) => a.defId === 'echo_boss');
      return Boolean(echo && opps.some((o) => footprintDist(echo, o) <= 1));
    }
    case 'defeated_ally_once':
      return simState.figures.some((f) => f.team === 'monster' && f.hp <= 0);
    case 'opponent_failed_conviction_this_turn':
      return Boolean(simState.turnFailedConviction);
    case 'otherwise':
      return true;
    default:
      return false;
  }
}

/** Compute step-by-step PUSH (+1 away) or PULL (-1 toward) target displacement on a board */
export function computeDisplacement(originEntity, target, spaces, dirSign, board, figures, mutateTarget = false) {
  if (!originEntity || !target || target.col === null || target.col === undefined || target.hp <= 0 || !spaces || spaces <= 0) {
    return null;
  }
  const size = target.size || { w: 1, h: 1 };
  const from = { col: target.col, row: target.row };
  let cur = { col: target.col, row: target.row };
  const path = [{ ...cur }];

  const originCells = Array.isArray(originEntity) ? originEntity : getFootprintCells(originEntity);
  if (!originCells.length) return null;

  const makeCells = (col, row) => {
    const out = [];
    for (let dc = 0; dc < size.w; dc++) {
      for (let dr = 0; dr < size.h; dr++) out.push({ col: col + dc, row: row + dr });
    }
    return out;
  };

  // Find closest cell pair between origin footprint and target footprint to anchor push/pull vector
  let bestPairDist = Infinity;
  let oAnchor = originCells[0];
  let tAnchor = { col: cur.col, row: cur.row };
  for (const oc of originCells) {
    for (const tc of makeCells(cur.col, cur.row)) {
      const d = Math.hypot(tc.col - oc.col, tc.row - oc.row);
      if (d < bestPairDist) {
        bestPairDist = d;
        oAnchor = oc;
        tAnchor = tc;
      }
    }
  }
  const rawDx = (tAnchor.col - oAnchor.col) * dirSign;
  const rawDy = (tAnchor.row - oAnchor.row) * dirSign;
  const norm = Math.hypot(rawDx, rawDy) || 1;
  const ux = rawDx / norm;
  const uy = rawDy / norm;
  const idealDx = Math.sign(rawDx);
  const idealDy = Math.sign(rawDy);

  for (let i = 0; i < spaces; i++) {
    const curCells = makeCells(cur.col, cur.row);
    const curDist = footprintDist(originCells, curCells);
    if (dirSign < 0 && curDist <= 1) break;

    let bestCand = null;
    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        if (dc === 0 && dr === 0) continue;
        const nc = cur.col + dc;
        const nr = cur.row + dr;
        if (!canPlaceAnchor(nc, nr, size, board, figures, target.id)) continue;
        const nextDist = footprintDist(originCells, makeCells(nc, nr));
        if (dirSign > 0 && nextDist <= curDist) continue;
        if (dirSign < 0 && nextDist >= curDist) continue;

        const stepLen = Math.hypot(dc, dr);
        const dot = (dc * ux + dr * uy) / stepLen;
        const idealBonus = (dc === idealDx && dr === idealDy) ? 0.35 : 0;
        const cardinalBonus = (Math.abs(dc) + Math.abs(dr) === 1 && (idealDx === 0 || idealDy === 0)) ? 0.05 : 0;
        const distScore = dirSign > 0 ? nextDist * 0.01 : -nextDist * 0.25;
        const score = dot + idealBonus + cardinalBonus + distScore;
        if (!bestCand || score > bestCand.score) {
          bestCand = { col: nc, row: nr, score };
        }
      }
    }
    if (!bestCand) break;
    cur = { col: bestCand.col, row: bestCand.row };
    path.push({ ...cur });
    if (mutateTarget) {
      target.col = cur.col;
      target.row = cur.row;
    }
  }

  return {
    targetId: target.id,
    targetName: target.name,
    kind: dirSign > 0 ? 'push' : 'pull',
    from,
    to: cur,
    path,
    spacesMoved: path.length - 1,
    requestedSpaces: spaces,
    blocked: (path.length - 1) < spaces && !(dirSign < 0 && footprintDist(originCells, makeCells(cur.col, cur.row)) <= 1),
  };
}

function buildDisplacePlansForAction(act, simMonster, def, simBoardState, context, fallbackTargetId = null) {
  const opps = getOpponents(simBoardState);
  const type = act.type || '';
  let plans = [];

  if (type === 'push_hit_targets') {
    const spaces = typeof act.spaces === 'number' ? act.spaces : 2;
    const pool = context?.recentHitTargets?.length
      ? context.recentHitTargets
      : (fallbackTargetId ? opps.filter((o) => o.id === fallbackTargetId) : opps.filter((o) => footprintDist(simMonster, o) <= 2));
    for (const ref of pool) {
      const live = simBoardState.figures.find((f) => f.id === ref.id);
      if (!live) continue;
      const dp = computeDisplacement(simMonster, live, spaces, +1, simBoardState.board, simBoardState.figures, true);
      if (dp) plans.push({ ...dp, force: act.force });
    }
  } else if (type === 'push' || type === 'push_and_inflict' || (type === 'aoe_adjacent' && act.push)) {
    const spaces = typeof (act.spaces ?? act.push) === 'number' ? (act.spaces ?? act.push) : 2;
    const pool = (type === 'aoe_adjacent')
      ? opps.filter((o) => footprintDist(simMonster, o) <= 1)
      : opps.filter((o) => o.id === fallbackTargetId);
    for (const ref of pool) {
      const dp = computeDisplacement(simMonster, ref, spaces, +1, simBoardState.board, simBoardState.figures, true);
      if (dp) plans.push({ ...dp, force: act.force, note: act.spaces === 'dmg' ? 'X = Damage dealt (preview 2)' : undefined });
    }
  } else if (type === 'pull_all_soi' || (type === 'cast_spell_all_soi' && act.pull)) {
    const soi = act.soi || def.soi || 5;
    const spaces = typeof (act.spaces ?? act.pull) === 'number' ? (act.spaces ?? act.pull) : 4;
    const pool = opps.filter((o) => footprintDist(simMonster, o) <= soi)
      .sort((a, b) => footprintDist(simMonster, a) - footprintDist(simMonster, b));
    for (const o of pool) {
      const dp = computeDisplacement(simMonster, o, spaces, -1, simBoardState.board, simBoardState.figures, true);
      if (dp) plans.push({ ...dp, force: act.force });
    }
  } else if (type === 'pull_all_self_or_token') {
    const rng = act.range || 6;
    const spaces = typeof act.spaces === 'number' ? act.spaces : 4;
    const toks = (simBoardState.board.tokens || []).filter((t) => t.type === act.tokenType);
    for (const o of opps) {
      const origins = [
        { entity: getFootprintCells(simMonster), dist: footprintDist(simMonster, o) },
        ...toks.map((t) => ({ entity: [{ col: t.col, row: t.row }], dist: footprintDist([{ col: t.col, row: t.row }], o) })),
      ].filter((x) => x.dist <= rng).sort((a, b) => a.dist - b.dist);
      if (origins.length) {
        const dp = computeDisplacement(origins[0].entity, o, spaces, -1, simBoardState.board, simBoardState.figures, true);
        if (dp) plans.push({ ...dp, force: act.force });
      }
    }
  } else if (type === 'cast_spell_farthest_two' && act.pull) {
    const soi = act.soi || def.soi || 5;
    const pool = opps.filter((o) => footprintDist(simMonster, o) <= soi)
      .sort((a, b) => footprintDist(simMonster, b) - footprintDist(simMonster, a))
      .slice(0, 2);
    for (const o of pool) {
      const dp = computeDisplacement(simMonster, o, act.pull, -1, simBoardState.board, simBoardState.figures, true);
      if (dp) plans.push({ ...dp, force: act.force });
    }
  } else if (type === 'pull' || type === 'pull_if_hit_check') {
    const spaces = typeof (act.spaces ?? act.pull) === 'number' ? (act.spaces ?? act.pull) : 4;
    const pool = fallbackTargetId ? opps.filter((o) => o.id === fallbackTargetId) : [];
    for (const o of pool) {
      const dp = computeDisplacement(simMonster, o, spaces, -1, simBoardState.board, simBoardState.figures, true);
      if (dp) plans.push({ ...dp, force: act.force || act.check });
    }
  }
  return plans;
}

/** Expand an action + nested Follow-Up (FU) skills into atomic interactive steps */
function expandActionSteps(branch, act, simMonster, def, simBoardState, context, stepsOut, chainGroupCounter) {
  const isMove = act.type.startsWith('move_') || act.type === 'move_burrowed';
  const isAttack = act.type.includes('attack') || act.type === 'melee_attack' || act.type === 'ranged_attack';
  const isSpell = act.type.includes('spell');

  // Helper to attach optional Burst Symbol FU without breaking sibling conditional steps
  const pushSymbolFuIfNeeded = (attackStep, groupId) => {
    const burstSym = def.symbolAbilities?.burst;
    if ((attackStep.type.includes('attack') || attackStep.type.includes('spell')) && burstSym && /\bFU:/i.test(burstSym)) {
      stepsOut.push({
        id: `step_${stepsOut.length}`,
        branchIndex: branch.branch,
        branchCondition: 'Symbol Trigger (💥 Burst)',
        type: 'fu_symbol',
        kindLabel: '💥 SYMBOL FU',
        summary: `${burstSym} (Only if 💥 rolled on dice)`,
        isFU: true,
        isSymbolTrigger: true,
        optionalTrigger: '💥 Burst rolled',
        chainGroupId: groupId,
        parentStepId: attackStep.id,
        dicePool: null,
        symbolAbilities: def.symbolAbilities || {},
        targetId: attackStep.targetId,
        targetName: attackStep.targetName,
        targetReason: 'Break chain if no 💥 rolled or target immune (attack still hits)',
        targetPos: attackStep.targetPos,
        movePlan: null,
        displacePlans: null,
        rawAction: { type: 'symbol_fu', text: burstSym },
      });
    }
  };

  // Multi-target Melee Attack All (Adjacent or Reach X) — emits one atomic attack per eligible opponent
  if (act.type === 'melee_attack_all_within_reach' || act.type === 'melee_attack_all_adjacent') {
    const rng = act.type.includes('adjacent') ? 1 : (act.reach || act.range || 1);
    let pool = (act.includeAllFigures
      ? simBoardState.figures.filter((f) => f.id !== simMonster.id && f.hp > 0 && f.col !== null)
      : getOpponents(simBoardState)
    ).filter((o) => footprintDist(simMonster, o) <= rng);

    if (act.onlyUndamagedThisTurn) {
      pool = pool.filter((o) => !context.damagedThisTurn.has(o.id));
    }

    if (pool.length === 0) {
      const groupId = ++chainGroupCounter.val;
      context.recentHitTargets = [];
      stepsOut.push({
        id: `step_${stepsOut.length}`,
        branchIndex: branch.branch,
        branchCondition: branch.conditionText,
        type: act.type,
        kindLabel: 'ABILITY',
        summary: act.onlyUndamagedThisTurn
          ? `${act.desc} — No undamaged opponents remain within Reach ${rng}.`
          : `${act.desc} — No opponents within Reach ${rng}.`,
        isFU: false,
        isConditionalThen: Boolean(act.isConditionalThen),
        chainGroupId: groupId,
        parentStepId: null,
        dicePool: null,
        symbolAbilities: def.symbolAbilities || {},
        targetId: null,
        targetName: 'None eligible',
        targetReason: act.onlyUndamagedThisTurn ? 'Opponents in Reach 2 already took Damage this turn' : `None within Reach ${rng}`,
        targetPos: null,
        movePlan: null,
        displacePlans: null,
        rawAction: act,
      });
      return;
    }

    const groupId = ++chainGroupCounter.val;
    context.lastChainGroupId = groupId;
    context.recentHitTargets = [];
    for (const tgt of pool) {
      context.damagedThisTurn.add(tgt.id);
      context.recentHitTargets.push(tgt);
      context.lastTargetId = tgt.id;
      const s = {
        id: `step_${stepsOut.length}`,
        branchIndex: branch.branch,
        branchCondition: branch.conditionText,
        type: act.type,
        kindLabel: 'ATTACK',
        summary: pool.length > 1 ? `${act.desc} [Target: ${tgt.name}]` : act.desc,
        isFU: false,
        isConditionalThen: Boolean(act.isConditionalThen),
        chainGroupId: groupId,
        parentStepId: null,
        dicePool: act.dice || [...(simMonster.combatDice || def.stats.combatDice || [])],
        symbolAbilities: def.symbolAbilities || {},
        targetId: tgt.id,
        targetName: tgt.name,
        targetReason: `Within Reach ${rng} (dist ${footprintDist(simMonster, tgt)})`,
        targetPos: { col: tgt.col, row: tgt.row },
        movePlan: null,
        displacePlans: null,
        rawAction: act,
      };
      stepsOut.push(s);

      let fu = act.followUp;
      let parentId = s.id;
      let fuDepth = 1;
      while (fu) {
        const fuDisplace = buildDisplacePlansForAction(fu, simMonster, def, simBoardState, context, s.targetId);
        const fuStep = {
          id: `step_${stepsOut.length}`,
          branchIndex: branch.branch,
          branchCondition: branch.conditionText,
          type: fu.type || 'fu',
          kindLabel: `FU LINK ${fuDepth}`,
          summary: fu.desc || 'Resolve Follow-Up effect.',
          isFU: true,
          chainGroupId: groupId,
          parentStepId: parentId,
          dicePool: fu.type === 'melee_attack' ? [...(simMonster.combatDice || def.stats.combatDice || [])] : null,
          symbolAbilities: def.symbolAbilities || {},
          targetId: s.targetId,
          targetName: s.targetName,
          targetReason: `Follow-Up on ${s.targetName || 'target'} (Requires Hit / Condition)`,
          targetPos: s.targetPos,
          movePlan: null,
          displacePlans: fuDisplace.length ? fuDisplace : null,
          rawAction: fu,
        };
        stepsOut.push(fuStep);
        parentId = fuStep.id;
        fu = fu.followUp;
        fuDepth++;
      }
      pushSymbolFuIfNeeded(s, groupId);
    }
    return;
  }

  const stepIdx = stepsOut.length;

  let step = {
    id: `step_${stepIdx}`,
    branchIndex: branch.branch,
    branchCondition: branch.conditionText,
    type: act.type,
    kindLabel: isMove ? 'MOVE' : isAttack ? 'ATTACK' : isSpell ? 'SPELL' : 'ABILITY',
    summary: act.desc,
    isFU: false,
    isConditionalThen: Boolean(act.isConditionalThen),
    chainGroupId: null,
    parentStepId: null,
    dicePool: act.dice || (isAttack ? [...(simMonster.combatDice || def.stats.combatDice || [])] : isSpell ? ['purple'] : null),
    symbolAbilities: def.symbolAbilities || {},
    targetId: null,
    targetName: null,
    targetReason: null,
    targetPos: null,
    movePlan: null,
    displacePlans: null,
    rawAction: act,
  };

  if (act.bonusDmgDice) {
    step.dicePool = [...(step.dicePool || []), ...act.bonusDmgDice];
  }

  if (isMove && act.onlyIfNotFlanking) {
    const opps = getOpponents(simBoardState);
    const allies = getAllies(simMonster, simBoardState);
    const alreadyFlanking = opps.some((o) => footprintDist(simMonster, o) <= (act.range || 2) && isFlankedBy(getFootprintCells(simMonster), o, allies));
    if (alreadyFlanking) return;
  }

  if (isMove) {
    const mp = planMoveAction(simMonster, def, act, simBoardState, context);
    step.movePlan = mp;
    step.targetId = mp.targetRef?.id || null;
    step.targetName = mp.targetRef?.name || null;
    step.targetPos = mp.targetRef ? { col: mp.targetRef.col, row: mp.targetRef.row } : null;
    step.targetReason = mp.moveNote;
    step.summary = `${act.desc} (${mp.from.col},${mp.from.row} → ${mp.to.col},${mp.to.row})`;
    // Advance simMonster on cloned board so subsequent steps see new position!
    simMonster.col = mp.to.col;
    simMonster.row = mp.to.row;
  } else if (isAttack || isSpell) {
    const opps = getOpponents(simBoardState);
    const rng = act.reach || act.range || (isSpell ? (def.soi || 5) : 1);
    const isAdj = act.type.includes('adjacent');
    const isLosOnly = act.type.includes('los');
    const inRng = opps.filter((o) => {
      if (isAdj) return footprintDist(simMonster, o) <= 1;
      if (isLosOnly) return hasLoS(simMonster, o, simBoardState.board);
      return footprintDist(simMonster, o) <= rng && hasLoS(simMonster, o, simBoardState.board);
    });
    const pool = inRng;
    if (act.target === 'same' && context.lastTargetId) {
      const prevT = opps.find((o) => o.id === context.lastTargetId) || pool[0];
      if (prevT) {
        step.targetId = prevT.id;
        step.targetName = prevT.name;
        step.targetReason = 'Same Target as previous Attack';
        step.targetPos = { col: prevT.col, row: prevT.row };
        context.damagedThisTurn.add(prevT.id);
        context.recentHitTargets = [prevT];
      }
    } else if (pool.length) {
      const picked = pickTarget(pool, act.target || 'nearest', simMonster, simBoardState, def);
      if (picked.target) {
        step.targetId = picked.target.id;
        step.targetName = picked.target.name;
        step.targetReason = picked.reason;
        step.targetPos = { col: picked.target.col, row: picked.target.row };
        context.lastTargetId = picked.target.id;
        context.damagedThisTurn.add(picked.target.id);
        context.recentHitTargets = [picked.target];
      }
    } else {
      step.targetReason = 'No valid target in Range / Line of Sight';
    }
    if (isSpell) simBoardState.turnFailedConviction = true;
  }

  // Compute push / pull displacement plans and advance simFigures positions!
  const displacePlans = buildDisplacePlansForAction(act, simMonster, def, simBoardState, context, step.targetId || context.lastTargetId);
  if (displacePlans.length) {
    step.displacePlans = displacePlans;
    step.kindLabel = displacePlans[0].kind === 'push' ? 'PUSH' : 'PULL';
    if (!step.targetId && displacePlans[0]) {
      step.targetId = displacePlans[0].targetId;
      step.targetName = displacePlans.map((d) => d.targetName).join(', ');
      step.targetPos = displacePlans[0].to;
      step.targetReason = displacePlans.map((d) => `${d.targetName}: (${d.from.col},${d.from.row}) → (${d.to.col},${d.to.row})`).join(' • ');
    }
  }

  const groupId = (act.isConditionalThen && context.lastChainGroupId)
    ? context.lastChainGroupId
    : ++chainGroupCounter.val;
  if (!act.isConditionalThen) context.lastChainGroupId = groupId;
  step.chainGroupId = groupId;
  stepsOut.push(step);

  // If this action has Follow-Up (FU) link(s), emit each link in order!
  let fu = act.followUp;
  let parentId = step.id;
  let fuDepth = 1;
  while (fu) {
    const fuDisplace = buildDisplacePlansForAction(fu, simMonster, def, simBoardState, context, step.targetId);
    const fuStep = {
      id: `step_${stepsOut.length}`,
      branchIndex: branch.branch,
      branchCondition: branch.conditionText,
      type: fu.type || 'fu',
      kindLabel: `FU LINK ${fuDepth}`,
      summary: fu.desc || 'Resolve Follow-Up effect.',
      isFU: true,
      chainGroupId: groupId,
      parentStepId: parentId,
      dicePool: fu.type === 'melee_attack' ? [...(simMonster.combatDice || def.stats.combatDice || [])] : null,
      symbolAbilities: def.symbolAbilities || {},
      targetId: step.targetId,
      targetName: step.targetName,
      targetReason: `Follow-Up on ${step.targetName || 'target'} (Requires Hit / Condition)`,
      targetPos: fuDisplace[0]?.to || step.targetPos,
      movePlan: null,
      displacePlans: fuDisplace.length ? fuDisplace : null,
      rawAction: fu,
    };
    stepsOut.push(fuStep);
    parentId = fuStep.id;
    fu = fu.followUp;
    fuDepth++;
  }

  // Also check passive/symbol Follow-Up triggers (e.g. Chains of Perdition, Symbol 💥 FU)
  if (isAttack && !context.passiveFuAdded) {
    const chainPassive = (def.passives || []).find((p) => /Chains of Perdition/i.test(p.name));
    if (chainPassive) {
      context.passiveFuAdded = true;
      stepsOut.push({
        id: `step_${stepsOut.length}`,
        branchIndex: branch.branch,
        branchCondition: 'Passive: Chains of Perdition',
        type: 'melee_attack',
        kindLabel: 'PASSIVE FU',
        summary: 'FU (Chains of Perdition — first hit this turn): Make another Attack with same Range & Damage Type vs same target.',
        isFU: true,
        chainGroupId: groupId,
        parentStepId: step.id,
        dicePool: [...(simMonster.combatDice || def.stats.combatDice || [])],
        symbolAbilities: def.symbolAbilities || {},
        targetId: step.targetId,
        targetName: step.targetName,
        targetReason: `Chains of Perdition FU on ${step.targetName || 'target'}`,
        targetPos: step.targetPos,
        movePlan: null,
        rawAction: { type: 'melee_attack', target: 'same' },
      });
    }
    const resPassive = (def.passives || []).find((p) => /^Resonance$/i.test(p.name));
    if (resPassive) {
      context.passiveFuAdded = true;
      const soi = simMonster.soi || def.soi || 5;
      const inSoiOpps = getOpponents(simBoardState).filter((o) => footprintDist(simMonster, o) <= soi && hasLoS(simMonster, o, simBoardState.board));
      const resTargets = inSoiOpps.slice(0, 2);
      const tgtNames = resTargets.map((t) => t.name).join(' & ') || 'Opponents in SOI';
      stepsOut.push({
        id: `step_${stepsOut.length}`,
        branchIndex: branch.branch,
        branchCondition: act.grantsBurst ? 'Passive: Resonance (💥 Guaranteed by Branch 1!)' : 'Passive: Resonance (Requires 💥 Burst)',
        type: 'cast_spell',
        kindLabel: act.grantsBurst ? 'PASSIVE FU (💥)' : 'PASSIVE FU (IF 💥)',
        summary: `FU (Resonance): Cast SPELL 6 vs up to 2 different opponents within SOI (${tgtNames}). Roll Casting die for MAGIC DMG.`,
        isFU: true,
        chainGroupId: groupId,
        parentStepId: step.id,
        dicePool: [...(simMonster.casting || def.stats.casting || ['red'])],
        symbolAbilities: def.symbolAbilities || {},
        targetId: resTargets[0]?.id || step.targetId,
        targetName: tgtNames,
        targetReason: act.grantsBurst ? `Triggered by Attack's guaranteed 💥 (${resTargets.length} target(s) in SOI)` : 'Triggered if 💥 Burst rolled (Break Chain if none)',
        targetPos: resTargets[0] ? { col: resTargets[0].col, row: resTargets[0].row } : step.targetPos,
        movePlan: null,
        rawAction: { type: 'cast_spell', force: 6, maxTargets: 2 },
      });
    }
  }
  pushSymbolFuIfNeeded(step, groupId);
}

/** Build the complete predicted Activation Plan for clicking ANY monster on the board */
export function buildMonsterActivationPlan(monster, board, figures) {
  const def = MONSTERS_BY_ID[monster.defId];
  if (!def) return null;

  // Deep clone simulation snapshot so multi-step prediction updates positions cleanly without mutating live state yet
  const simBoard = JSON.parse(JSON.stringify(board));
  const simFigures = JSON.parse(JSON.stringify(figures));
  const simMonster = simFigures.find((f) => f.id === monster.id);
  const simState = { board: simBoard, figures: simFigures, turnFailedConviction: false };

  const branchDiagnostics = [];
  const steps = [];
  const context = {
    lastTargetId: null,
    lastChainGroupId: null,
    passiveFuAdded: false,
    damagedThisTurn: new Set(),
    recentHitTargets: [],
  };
  const chainCounter = { val: 0 };

  let stopped = false;
  let forceOtherwise = false;

  for (const branch of def.aiFlowchart) {
    if (stopped) {
      branchDiagnostics.push({
        branch: branch.branch,
        conditionText: branch.conditionText,
        status: 'skipped',
        continueDown: branch.continueDown,
      });
      continue;
    }
    if (forceOtherwise && branch.condition !== 'otherwise') {
      branchDiagnostics.push({
        branch: branch.branch,
        conditionText: branch.conditionText,
        status: 'skipped',
        continueDown: branch.continueDown,
      });
      continue;
    }

    const matched = evaluateBranchCondition(branch, simMonster, def, simState);
    branchDiagnostics.push({
      branch: branch.branch,
      conditionText: branch.conditionText,
      status: matched ? 'matched' : 'false',
      continueDown: branch.continueDown,
    });

    if (matched) {
      for (const act of branch.actions) {
        const repeat = act.count || 1;
        for (let r = 0; r < repeat; r++) {
          const singleAct = repeat > 1 ? { ...act, desc: `${act.desc} (${r + 1}/${repeat})` } : act;
          expandActionSteps(branch, singleAct, simMonster, def, simState, context, steps, chainCounter);
        }
      }
      if (branch.jumpToOtherwise) {
        forceOtherwise = true;
      } else if (!branch.continueDown) {
        stopped = true;
      }
    }
  }

  return {
    monsterId: monster.id,
    def,
    branchDiagnostics,
    steps: steps.map((s) => ({ ...s, status: 'pending', rollResult: null })),
    currentStepIdx: 0,
    brokenGroups: [],
  };
}

export function rollDicePool(diceKeys) {
  const results = (diceKeys || []).map((k) => {
    const def = DICE_DEFS[k] || DICE_DEFS.white;
    const faceIdx = Math.floor(Math.random() * def.faces.length);
    const face = def.faces[faceIdx];
    return {
      dieKey: k,
      faceIdx,
      faceImg: `public/dice/${k}_${faceIdx}.png`,
      ...face,
    };
  });
  return {
    results,
    totalAtk: results.reduce((s, r) => s + (r.atk || 0), 0),
    shields: results.reduce((s, r) => s + (r.shields || 0), 0),
    books: results.reduce((s, r) => s + (r.books || 0), 0),
    bursts: results.reduce((s, r) => s + (r.bursts || 0), 0),
    skulls: results.filter((r) => r.skull).length,
  };
}

/**
 * Rulebook p.21, 39-40 Adventurer Move Action reachability:
 * - Orthogonal steps only (no diagonal movement during normal Move Action).
 * - Blocked by Void, Impassable (Obstructing), Chasm, and opposing figures.
 * - May move through Allies, cannot end on Allies.
 * - Leaving Hindering (Difficult), Water, or an Ally's space costs 2 Movement (non-stacking).
 */
export function computeAdventurerMoveRange(adv, board, figures) {
  const maxMove = Math.max(0, Number(adv?.movement) || 0);
  const reachable = new Map();
  if (!adv || adv.col === null || adv.col === undefined || adv.row === null || adv.row === undefined || maxMove <= 0) {
    return { reachable, maxMove };
  }

  const cols = board.cols;
  const rows = board.rows;
  const voidSet = new Set(board.voidCells || []);
  const imp = new Set(board.impassable || []);
  const difficult = new Set(board.difficult || []);
  const water = new Set(board.water || []);
  const dangerous = new Set(board.dangerous || []);
  const chasm = new Set(board.chasm || []);

  const enemyCells = new Set();
  const allyCells = new Set();
  for (const f of figures) {
    if (f.id === adv.id || f.hp <= 0 || f.col === null || f.burrowed) continue;
    for (const c of getFootprintCells(f)) {
      const k = `${c.col},${c.row}`;
      if (f.team === 'monster') enemyCells.add(k);
      else if (f.team === 'adv') allyCells.add(k);
    }
  }

  const startKey = `${adv.col},${adv.row}`;
  const distMap = new Map([[startKey, 0]]);
  const pq = [{ col: adv.col, row: adv.row, cost: 0 }];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  while (pq.length > 0) {
    pq.sort((a, b) => a.cost - b.cost);
    const cur = pq.shift();
    const ck = `${cur.col},${cur.row}`;
    if (cur.cost > (distMap.get(ck) ?? 999)) continue;

    // Leaving Hindering, Water, or an Ally's square costs 2 Movement Points (non-stacking).
    const leaveCost = (difficult.has(ck) || water.has(ck) || allyCells.has(ck)) ? 2 : 1;

    for (const [dc, dr] of dirs) {
      const nc = cur.col + dc;
      const nr = cur.row + dr;
      if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
      const nk = `${nc},${nr}`;
      if (voidSet.has(nk) || imp.has(nk) || chasm.has(nk) || dangerous.has(nk)) continue;
      if (enemyCells.has(nk)) continue;
      if (!elevationStepAllowed(getElevation(cur.col, cur.row, board), getElevation(nc, nr, board))) continue;

      const nextCost = cur.cost + leaveCost;
      if (nextCost > maxMove) continue;
      if (nextCost < (distMap.get(nk) ?? 999)) {
        distMap.set(nk, nextCost);
        pq.push({ col: nc, row: nr, cost: nextCost });
      }
    }
  }

  for (const [k, cost] of distMap.entries()) {
    if (cost >= 1 && cost <= maxMove && !allyCells.has(k)) {
      const [col, row] = k.split(',').map(Number);
      reachable.set(k, { col, row, cost });
    }
  }
  return { reachable, maxMove };
}

/**
 * Rulebook p.42-43 & p.22 Adventurer Line of Sight:
 * - Imaginary line from the CENTER of the acting figure's space to the CENTER of the target space.
 * - Blocked by Obstructing Terrain (impassable), Tile edges with no connecting Tile (Void),
 *   Elevation differences, and spaces occupied by OPPONENTS.
 * - Allies do not block but give -1 TO THE ATK ROLL; Hindering Terrain (difficult) also gives -1.
 *   These do not stack with themselves (max penalty is 1).
 * - Passing exactly through a diagonal corner: the player chooses which of the 2 adjacent spaces applies.
 * - Elevation: same Elevation may look through lower (not higher) spaces. Different Elevations may only look
 *   through spaces lower than the highest of the two, and figures on lower Elevations are ignored.
 * Returns { visible: Map<"col,row", { penalty: 0|1 }>, originKey }.
 */
export function computeFigureLineOfSight(fig, board, figures) {
  const visible = new Map();
  if (!fig || fig.col === null || fig.col === undefined || fig.row === null || fig.row === undefined) {
    return { visible, originKey: null, originKeys: [] };
  }
  const cols = board.cols;
  const rows = board.rows;
  const voidSet = new Set(board.voidCells || []);
  const imp = new Set(board.impassable || []);
  const difficult = new Set(board.difficult || []);
  const originCells = getFootprintCells(fig);
  const originKeys = originCells.map((oc) => `${oc.col},${oc.row}`);
  const originSet = new Set(originKeys);
  const originKey = originKeys[0] || `${fig.col},${fig.row}`;

  const occupants = new Map();
  for (const f of figures) {
    if (f.id === fig.id || f.hp <= 0 || f.col === null || f.col === undefined || f.burrowed) continue;
    for (const c of getFootprintCells(f)) occupants.set(`${c.col},${c.row}`, f);
  }

  // Returns null when the intermediate space blocks LoS, otherwise its ATK penalty (0 or 1).
  const makeEvalMid = (e1, e2) => {
    const sameElev = e1 === e2;
    const maxE = Math.max(e1, e2);
    return (c, r) => {
      if (c < 0 || c >= cols || r < 0 || r >= rows) return null;
      const k = `${c},${r}`;
      if (voidSet.has(k) || imp.has(k)) return null;
      const cellE = getElevation(c, r, board);
      if (sameElev) {
        if (cellE > e1) return null;
      } else if (cellE >= maxE) {
        return null;
      }
      let pen = 0;
      if (difficult.has(k)) pen = 1;
      const occ = occupants.get(k);
      if (occ && sameElev) {
        if (occ.team !== fig.team) return null; // opponents block LoS
        pen = 1; // allies give -1 TO THE ATK ROLL
      }
      return pen;
    };
  };

  const traceFrom = (ox, oy, tx, ty, evalMid) => {
    const dx = tx - ox;
    const dy = ty - oy;
    const nx = Math.abs(dx);
    const ny = Math.abs(dy);
    const sgnX = Math.sign(dx);
    const sgnY = Math.sign(dy);
    let x = ox;
    let y = oy;
    let ix = 0;
    let iy = 0;
    let penalty = 0;
    while (ix < nx || iy < ny) {
      const decision = (1 + 2 * ix) * ny - (1 + 2 * iy) * nx;
      if (decision === 0) {
        // Exactly through a corner: choose whichever of the 2 side spaces is better.
        const a = evalMid(x + sgnX, y);
        const b = evalMid(x, y + sgnY);
        if (a === null && b === null) return null;
        penalty = Math.max(penalty, Math.min(a ?? 9, b ?? 9));
        x += sgnX;
        y += sgnY;
        ix++;
        iy++;
      } else if (decision < 0) {
        x += sgnX;
        ix++;
      } else {
        y += sgnY;
        iy++;
      }
      if (x !== tx || y !== ty) {
        const m = evalMid(x, y);
        if (m === null) return null;
        penalty = Math.max(penalty, m);
      }
    }
    return penalty;
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const k = `${c},${r}`;
      if (originSet.has(k) || voidSet.has(k) || imp.has(k)) continue;
      const e2 = getElevation(c, r, board);
      let bestPen = null;
      for (const oc of originCells) {
        const e1 = getElevation(oc.col, oc.row, board);
        const pen = traceFrom(oc.col, oc.row, c, r, makeEvalMid(e1, e2));
        if (pen !== null && (bestPen === null || pen < bestPen)) {
          bestPen = pen;
          if (bestPen === 0) break;
        }
      }
      if (bestPen === null) continue;
      visible.set(k, { penalty: difficult.has(k) ? 1 : Math.min(1, bestPen) });
    }
  }
  return { visible, originKey, originKeys };
}

export function computeAdventurerLineOfSight(adv, board, figures) {
  return computeFigureLineOfSight(adv, board, figures);
}

export function computeMonsterLineOfSight(monster, board, figures) {
  return computeFigureLineOfSight(monster, board, figures);
}

/**
 * Compute Fire Emblem-style movement cells (blue) & attack threat cells (red)
 * for a monster based on its actual aiFlowchart (melee, reach, ranged, spell, LoS).
 */
export function computeMonsterThreatRanges(monster, board, figures) {
  const moveCells = new Set();
  const attackCells = new Set();
  if (!monster || monster.col === null || monster.col === undefined || monster.row === null || monster.row === undefined) {
    return { moveCells, attackCells, maxAtkRange: 0 };
  }
  const def = MONSTERS_BY_ID[monster.defId] || {};
  const size = monster.size || def.size || { w: 1, h: 1 };
  const simState = { board, figures };
  const mv = getEffectiveMovement(monster, def, simState);
  const { validStops } = computeReachableAnchors(monster, mv, simState);

  const stops = [...validStops.values()];
  if (!stops.length) stops.push({ col: monster.col, row: monster.row, cost: 0 });

  for (const s of stops) {
    for (let dc = 0; dc < size.w; dc++) {
      for (let dr = 0; dr < size.h; dr++) {
        moveCells.add(`${s.col + dc},${s.row + dr}`);
      }
    }
  }

  let meleeReach = 0;
  let rangedDist = 0;
  let losUnlimited = false;
  const soi = def.soi || monster.soi || 5;

  for (const b of (def.aiFlowchart || [])) {
    for (const a of (b.actions || [])) {
      const t = a.type || '';
      if (t.includes('melee_attack')) {
        meleeReach = Math.max(meleeReach, Number(a.reach) || 1);
      } else if (t.includes('ranged_attack')) {
        rangedDist = Math.max(rangedDist, Number(a.range) || soi);
      } else if (t === 'cast_spell_all_los' || t === 'aoe_los') {
        losUnlimited = true;
      } else if (t === 'cast_spell_all_adjacent') {
        meleeReach = Math.max(meleeReach, 1);
      } else if (t.includes('cast_spell')) {
        rangedDist = Math.max(rangedDist, Number(a.range) || soi);
      }
    }
  }
  if (meleeReach === 0 && rangedDist === 0 && !losUnlimited) meleeReach = 1;
  const maxAtkRange = losUnlimited ? 99 : Math.max(meleeReach, rangedDist);

  const cols = board.cols;
  const rows = board.rows;
  const voidSet = new Set(board.voidCells || []);
  const imp = new Set(board.impassable || []);

  const anchorDistToCell = (s, c, r) => {
    let best = 999;
    for (let dc = 0; dc < size.w; dc++) {
      for (let dr = 0; dr < size.h; dr++) {
        const d = Math.max(Math.abs((s.col + dc) - c), Math.abs((s.row + dr) - r));
        if (d < best) best = d;
      }
    }
    return best;
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const k = `${c},${r}`;
      if (moveCells.has(k) || voidSet.has(k) || imp.has(k)) continue;
      const targetDummy = { col: c, row: r, size: { w: 1, h: 1 } };
      for (const s of stops) {
        const d = anchorDistToCell(s, c, r);
        if (d > maxAtkRange) continue;
        if (d <= 1 || hasLoS({ col: s.col, row: s.row, size }, targetDummy, board)) {
          attackCells.add(k);
          break;
        }
      }
    }
  }
  return { moveCells, attackCells, maxAtkRange };
}
