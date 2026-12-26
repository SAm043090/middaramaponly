import { DICE_DEFS } from '../data/gameData.js';
import { ENEMY_AI_DB } from '../data/enemyAIDB.js';

export { ENEMY_AI_DB };

export function chebyshevDist(a, b) {
  return Math.max(Math.abs(a.col - b.col), Math.abs(a.row - b.row));
}

export function getElevation(cell, state) {
  if (!cell || !state?.encounter?.elevation2) return 1;
  return state.encounter.elevation2.includes(`${cell.col},${cell.row}`) ? 2 : 1;
}

// Rulebook p.22: If attacker & target are on different Elevations, attacker on higher Elevation must be on edge
// (simplified: no intermediate higher-elevation cell strictly between them)
export function hasElevationLoS(a, b, state) {
  const ea = getElevation(a, state);
  const eb = getElevation(b, state);
  if (ea === eb) return true;
  const high = ea > eb ? a : b;
  const low = ea > eb ? b : a;
  const highElev = Math.max(ea, eb);
  // Check step from high toward low: if immediate step toward low is still highElev and dist > 1, LoS is blocked by high ground
  const dc = Math.sign(low.col - high.col);
  const dr = Math.sign(low.row - high.row);
  const nextCell = { col: high.col + dc, row: high.row + dr };
  if (chebyshevDist(high, low) > 1 && getElevation(nextCell, state) === highElev) {
    return false;
  }
  return true;
}

export function verifyStepInvariants(state, stepLabel) {
  const errors = [];
  const cols = state.encounter.gridCols;
  const rows = state.encounter.gridRows;
  const imp = new Set(state.encounter.impassable);
  const occupied = new Map();

  for (const a of state.adventurers) {
    if (a.hp < 0 || a.hp > a.maxHp || Number.isNaN(a.hp)) {
      errors.push(`Invalid HP on ${a.name}: ${a.hp}/${a.maxHp}`);
    }
    if (a.sp < 0 || a.sp > a.spMax || Number.isNaN(a.sp)) {
      errors.push(`Invalid SP on ${a.name}: ${a.sp}/${a.spMax}`);
    }
    if (a.col !== null && a.hp > 0) {
      if (a.col < 0 || a.col >= cols || a.row < 0 || a.row >= rows) {
        errors.push(`${a.name} out of bounds: (${a.col},${a.row})`);
      }
      if (imp.has(`${a.col},${a.row}`)) {
        errors.push(`${a.name} on Impassable: (${a.col},${a.row})`);
      }
      const k = `${a.col},${a.row}`;
      if (occupied.has(k)) {
        errors.push(`Overlap at ${k}: ${occupied.get(k)} & ${a.name}`);
      }
      occupied.set(k, a.name);
    }
  }

  for (const e of state.enemies) {
    if (e.hp < 0 || e.hp > e.maxHp || Number.isNaN(e.hp)) {
      errors.push(`Invalid HP on ${e.name}: ${e.hp}/${e.maxHp}`);
    }
    if (e.hp > 0) {
      if (e.col < 0 || e.col >= cols || e.row < 0 || e.row >= rows) {
        errors.push(`${e.name} out of bounds: (${e.col},${e.row})`);
      }
      if (imp.has(`${e.col},${e.row}`)) {
        errors.push(`${e.name} on Impassable: (${e.col},${e.row})`);
      }
      const k = `${e.col},${e.row}`;
      if (occupied.has(k)) {
        errors.push(`Overlap at ${k}: ${occupied.get(k)} & ${e.name}`);
      }
      occupied.set(k, e.name);
    }
  }

  if (errors.length > 0) {
    return [`❌ INVARIANT FAILED [${stepLabel}]: ${errors.join(' | ')}`];
  }
  return [];
}

export function rollDie(dieKey) {
  const def = DICE_DEFS[dieKey];
  const faceIdx = Math.floor(Math.random() * def.faces.length);
  const face = def.faces[faceIdx];
  return {
    dieKey,
    faceIdx,
    faceImg: `public/dice/${dieKey}_${faceIdx}.png`,
    name: def.name,
    color: def.color,
    textColor: def.textColor,
    ...face,
  };
}

export function rollDicePool(diceKeys) {
  const results = diceKeys.map(rollDie);
  const totalAtk = results.reduce((s, r) => s + r.atk, 0);
  const shields = results.reduce((s, r) => s + (r.shields || 0), 0);
  const books = results.reduce((s, r) => s + (r.books || 0), 0);
  const bursts = results.reduce((s, r) => s + (r.bursts || 0), 0);
  const skulls = results.filter((r) => r.skull).length;
  return { results, totalAtk, shields, books, bursts, stars: bursts, skulls };
}

// Dijkstra/BFS reachable squares within movementPoints
export function computeReachable(start, maxMove, state, { ignoreTerrainCost = false, ignoreAllies = false, isEnemy = true } = {}) {
  const cols = state.encounter.gridCols;
  const rows = state.encounter.gridRows;
  const impassable = new Set(state.encounter.impassable);
  const dangerous = new Set(state.encounter.dangerous || []);
  const water = new Set(state.encounter.water);
  const difficult = new Set(state.encounter.difficult);

  const occupied = new Map();
  for (const adv of state.adventurers) {
    if (adv.col !== null && adv.hp > 0) occupied.set(`${adv.col},${adv.row}`, 'adv');
  }
  for (const en of state.enemies) {
    if (en.hp > 0 && !(en.col === start.col && en.row === start.row)) {
      occupied.set(`${en.col},${en.row}`, 'enemy');
    }
  }

  const dist = new Map();
  const prev = new Map();
  const startKey = `${start.col},${start.row}`;
  dist.set(startKey, 0);
  const queue = [{ col: start.col, row: start.row, cost: 0 }];

  while (queue.length > 0) {
    queue.sort((a, b) => a.cost - b.cost);
    const cur = queue.shift();
    const curKey = `${cur.col},${cur.row}`;
    if (cur.cost > (dist.get(curKey) ?? Infinity)) continue;

    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        if (dc === 0 && dr === 0) continue;
        const nc = cur.col + dc;
        const nr = cur.row + dr;
        if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
        const nKey = `${nc},${nr}`;
        if (impassable.has(nKey) || dangerous.has(nKey)) continue;

        const occ = occupied.get(nKey);
        if (occ === 'adv' && isEnemy) continue; // enemies cannot move through adventurers
        if (occ === 'enemy' && !isEnemy) continue; // adventurers cannot move through enemies
        if (occ === 'enemy' && isEnemy && !ignoreAllies) {
          // can pass through allies at +1 cost normally, cannot end on them
        }

        let stepCost = 1;
        // Rulebook p.96 Table 7: Costs 2 Movement Points to LEAVE Water or Hindering (Difficult)
        if (!ignoreTerrainCost && (water.has(curKey) || difficult.has(curKey))) {
          stepCost = 2;
        }
        if (occ === 'enemy' && isEnemy && !ignoreAllies) {
          stepCost += 1;
        }

        const newCost = cur.cost + stepCost;
        if (newCost <= maxMove && newCost < (dist.get(nKey) ?? Infinity)) {
          dist.set(nKey, newCost);
          prev.set(nKey, curKey);
          queue.push({ col: nc, row: nr, cost: newCost });
        }
      }
    }
  }

  // Filter out occupied squares as valid ending destinations
  const validEnds = [];
  for (const [k, cost] of dist.entries()) {
    if (k !== startKey && occupied.has(k)) continue;
    const [col, row] = k.split(',').map(Number);
    validEnds.push({ col, row, cost });
  }
  return { validEnds, dist, occupied };
}

// Compute true shortest-path distance from target cell to every walkable cell (for smart pathfinding around walls)
function computeDistMapFrom(target, state, { ignoreTerrainCost = false, ignoreAllies = false, isEnemy = true } = {}) {
  const cols = state.encounter.gridCols;
  const rows = state.encounter.gridRows;
  const impassable = new Set(state.encounter.impassable);
  const dangerous = new Set(state.encounter.dangerous || []);
  const water = new Set(state.encounter.water);
  const difficult = new Set(state.encounter.difficult);

  const dist = new Map();
  const startKey = `${target.col},${target.row}`;
  dist.set(startKey, 0);
  const queue = [{ col: target.col, row: target.row, cost: 0 }];

  while (queue.length > 0) {
    queue.sort((a, b) => a.cost - b.cost);
    const cur = queue.shift();
    const curKey = `${cur.col},${cur.row}`;
    if (cur.cost > (dist.get(curKey) ?? Infinity)) continue;

    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        if (dc === 0 && dr === 0) continue;
        const nc = cur.col + dc;
        const nr = cur.row + dr;
        if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
        const nKey = `${nc},${nr}`;
        if (impassable.has(nKey) || dangerous.has(nKey)) continue;

        let stepCost = 1;
        // Leaving Water or Hindering costs 2 Movement Points
        if (!ignoreTerrainCost && (water.has(curKey) || difficult.has(curKey))) {
          stepCost = 2;
        }
        const newCost = cur.cost + stepCost;
        if (newCost < (dist.get(nKey) ?? Infinity)) {
          dist.set(nKey, newCost);
          queue.push({ col: nc, row: nr, cost: newCost });
        }
      }
    }
  }
  return dist;
}

function moveTowardTarget(enemy, target, maxMove, state, opts) {
  const { validEnds } = computeReachable(enemy, maxMove, state, opts);
  if (validEnds.length === 0) return false;
  const targetDistMap = computeDistMapFrom(target, state, opts);
  const startDist = targetDistMap.get(`${enemy.col},${enemy.row}`) ?? Infinity;

  let best = { col: enemy.col, row: enemy.row, d: startDist, cheb: chebyshevDist(enemy, target) };
  for (const cell of validEnds) {
    const d = targetDistMap.get(`${cell.col},${cell.row}`) ?? Infinity;
    const cheb = chebyshevDist(cell, target);
    if (d < best.d || (d === best.d && cheb < best.cheb)) {
      best = { col: cell.col, row: cell.row, d, cheb };
    }
  }
  if (best.col !== enemy.col || best.row !== enemy.row) {
    enemy.col = best.col;
    enemy.row = best.row;
    return true;
  }
  return false;
}

export function processStatusPhase(figure, logs) {
  if (!figure || figure.hp <= 0) return;
  const eff = figure.effects || [];
  if (eff.includes('Poison')) {
    const r = rollDicePool(['purple']);
    const dmg = r.totalAtk;
    figure.hp = Math.max(0, figure.hp - dmg);
    logs.push(`  ☠️ ${figure.name} Status [Poison]: Purple die [${r.results[0].label}] = ${dmg} IRREDUCIBLE DMG (HP: ${figure.hp}/${figure.maxHp})`);
    if (figure.hp === 0) {
      logs.push(`  💀 ${figure.name} is Defeated by Poison!`);
      return;
    }
  }
  if (eff.includes('Condemn')) {
    if (figure.typeId === 'warden') {
      logs.push(`  🛡️ The Warden has IMMUNITY: CONDEMN.`);
    } else {
      const r = rollDicePool(['black']);
      if (r.skulls > 0) {
        figure.hp = 0;
        logs.push(`  💀 ${figure.name} Status [Condemn]: Rolled 💀 → Defeated!`);
        return;
      } else {
        logs.push(`  🕯️ ${figure.name} Status [Condemn]: Rolled ${r.results[0].label} → Survived`);
      }
    }
  }
  if (figure.typeId === 'warden' && figure.hp < figure.maxHp) {
    const prev = figure.hp;
    figure.hp = Math.min(figure.maxHp, figure.hp + 2);
    logs.push(`  💚 The Warden Status [Mutated Aberration]: HEAL 2 (${prev} → ${figure.hp}/${figure.maxHp})`);
  }
  if (eff.includes('Haste') && typeof figure.sp === 'number') {
    figure.sp = Math.min(figure.spMax || 4, figure.sp + 1);
    logs.push(`  ⚡ ${figure.name} Status [Haste]: +1 SP (${figure.sp}/${figure.spMax})`);
  }
}

function getEffectiveArmor(target) {
  const barrierBonus = (target.effects || []).includes('Barrier') ? 1 : 0;
  return (target.armor || 0) + barrierBonus;
}

function resolveEnemyAttack(attacker, target, dicePool, { isGevaudan = false, isAnimate = false, empower = false, state = null, label = 'ATK', logs }) {
  const pool = empower ? [...dicePool, 'black'] : [...dicePool];
  const roll = rollDicePool(pool);
  const diceSummary = roll.results.map((r) => `${r.name}:${r.label}`).join(', ');

  if (empower && roll.skulls > 0) {
    logs.push(`  🎲 ${label} (EMPOWERED) vs ${target.name}: [${diceSummary}] → 💀 SKULL! Auto-MISS`);
    return false;
  }

  let atkMod = 0;
  if ((attacker.effects || []).includes('Darkness')) atkMod -= 1;
  if (state && state.encounter.difficult.includes(`${target.col},${target.row}`)) atkMod -= 1;
  if (state && getElevation(attacker, state) > getElevation(target, state)) {
    atkMod += 1; // Rulebook p.22: +1 to Attack roll from higher Elevation
  }

  const finalAtk = roll.totalAtk + atkMod;
  const hit = finalAtk >= target.defense;

  if (!hit) {
    if ((attacker.effects || []).includes('Courage')) {
      attacker.effects = attacker.effects.filter((e) => e !== 'Courage');
      logs.push(`  🦁 ${attacker.name} missed and discarded Courage.`);
    }
    logs.push(`  🎲 ${label} vs ${target.name} (Def ${target.defense}): [${diceSummary}]${atkMod ? ` (${atkMod})` : ''} = ${finalAtk} → MISS`);
    return false;
  }

  const hasCourage = (attacker.effects || []).includes('Courage');
  const effShields = roll.shields + (hasCourage ? 1 : 0);
  const effBooks = roll.books + (hasCourage ? 1 : 0);

  // Rulebook p.41 Step 6a: +1 PHYSICAL DMG per point rolled above Defense
  const hitDiff = finalAtk - target.defense;
  // Step 6b: Spend Symbols
  let symbolDmg = effShields * 1;
  if (isGevaudan) {
    symbolDmg = effShields * 1 + roll.bursts * 2;
  } else if (isAnimate) {
    symbolDmg = (effBooks + effShields > 0 ? Math.min(effBooks, effShields) * 1 : 0) + roll.bursts * 2;
  }
  const rawDmg = hitDiff + symbolDmg;
  // Step 6c: Subtract Armor (plus Barrier)
  const armorPiercing = isGevaudan ? effBooks : 0;
  const effectiveArmor = Math.max(0, getEffectiveArmor(target) - armorPiercing);
  const finalDmg = Math.max(0, rawDmg - effectiveArmor);
  target.hp = Math.max(0, target.hp - finalDmg);

  logs.push(
    `  🎲 ${label} vs ${target.name} (Def ${target.defense}): [${diceSummary}] = ${finalAtk} → HIT! ` +
      `(Diff ${hitDiff} + Sym ${symbolDmg} - Arm ${effectiveArmor} = ${finalDmg} DMG; ${target.name} HP: ${target.hp}/${target.maxHp})`
  );
  if (target.hp === 0) {
    logs.push(`  💀 ${target.name} is Defeated!`);
  }
  return true;
}

function resolveForceCheck(attackerName, target, forceVal, effectName, logs) {
  // Conviction check: Adventurer rolls 2 White dice (simplified default) vs Force
  const roll = rollDicePool(['white', 'white']);
  const passed = roll.totalAtk >= forceVal;
  const diceSummary = roll.results.map((r) => r.label).join(', ');
  if (passed) {
    logs.push(`  ✨ ${target.name} Conviction Check vs FORCE ${forceVal}: [${diceSummary}] = ${roll.totalAtk} → RESISTED ${effectName}`);
    return false;
  } else {
    if (effectName === 'Poison' && !target.effects.includes('Poison')) {
      target.effects.push('Poison');
    }
    logs.push(`  ☠️ ${target.name} Conviction Check vs FORCE ${forceVal}: [${diceSummary}] = ${roll.totalAtk} → FAILED! Inflicted ${effectName}`);
    return true;
  }
}

export function runEnemyGroupTurn(groupTypeId, state) {
  const logs = [];
  const livingAdv = () => state.adventurers.filter((a) => a.hp > 0 && a.col !== null);
  const enemies = state.enemies.filter((e) => e.typeId === groupTypeId && e.hp > 0);

  if (enemies.length === 0) {
    logs.push(`No living ${groupTypeId === 'cave_sickle' ? 'Cave Sickles' : 'Gevaudan'} remaining.`);
    return logs;
  }

  // Sort by number (1, 2, 3...)
  enemies.sort((a, b) => a.number - b.number);

  for (const enemy of enemies) {
    processStatusPhase(enemy, logs);
    if (enemy.hp <= 0) continue;
    if ((enemy.effects || []).includes('Paralyze')) {
      logs.push(`  ⚡ ${enemy.name} is Paralyzed and skips Actions! (Paralyze discarded)`);
      enemy.effects = enemy.effects.filter((e) => e !== 'Paralyze');
      continue;
    }

    const targets = livingAdv();
    if (targets.length === 0) {
      logs.push(`All Adventurers are Defeated!`);
      break;
    }

    if (groupTypeId === 'cave_sickle') {
      runCaveSickleAI(enemy, state, logs);
    } else if (groupTypeId === 'gevaudan') {
      runGevaudanAI(enemy, state, logs);
    } else if (groupTypeId === 'animate') {
      runAnimateAI(enemy, state, logs);
    } else if (groupTypeId === 'water_loa') {
      runWaterLoaAI(enemy, state, logs);
    } else if (groupTypeId === 'earth_loa') {
      runEarthLoaAI(enemy, state, logs);
    } else if (groupTypeId === 'merk_hound') {
      runMerkHoundAI(enemy, state, logs);
    } else if (groupTypeId === 'warden') {
      runWardenAI(enemy, state, logs);
    }
  }

  return logs;
}

function runCaveSickleAI(sickle, state, logs) {
  const livingAdv = state.adventurers.filter((a) => a.hp > 0 && a.col !== null);
  if (livingAdv.length === 0) return;

  // Hive Mind: count other living Cave Sickles within SOI (5 spaces)
  const otherSicklesInSOI = state.enemies.filter(
    (e) => e.typeId === 'cave_sickle' && e.id !== sickle.id && e.hp > 0 && chebyshevDist(e, sickle) <= 5
  ).length;

  let dicePool = ['purple', 'purple'];
  let defBonus = 0;
  if (otherSicklesInSOI === 1) dicePool = ['white', 'purple'];
  else if (otherSicklesInSOI === 2) dicePool = ['white', 'white'];
  else if (otherSicklesInSOI === 3) {
    dicePool = ['white', 'white', 'black'];
    defBonus = 1;
  } else if (otherSicklesInSOI >= 4) {
    dicePool = ['white', 'orange', 'black'];
    defBonus = 2;
  }
  sickle.effectiveDefense = 8 + defBonus;

  logs.push(
    `▶ Cave Sickle #${sickle.number} at (${sickle.col},${sickle.row}) [Hive Mind: ${otherSicklesInSOI} allies in SOI → Dice: ${dicePool.join('+')}]`
  );

  const byMostDamage = (a, b) => (b.maxHp - b.hp) - (a.maxHp - a.hp) || chebyshevDist(sickle, a) - chebyshevDist(sickle, b);
  const byNearest = (a, b) => chebyshevDist(sickle, a) - chebyshevDist(sickle, b);

  // Branch 1: Is there an opponent adjacent?
  const adjOpps = livingAdv.filter((a) => chebyshevDist(sickle, a) <= 1).sort(byMostDamage);
  if (adjOpps.length > 0) {
    const target = adjOpps[0];
    logs.push(`  Branch 1: Opponent adjacent → Melee ATK against ${target.name} (most Damage) + 2 Follow-Ups`);
    const hit1 = resolveEnemyAttack(sickle, target, dicePool, { label: 'Melee ATK #1', logs });
    if (hit1 && target.hp > 0) {
      const hit2 = resolveEnemyAttack(sickle, target, dicePool, { label: 'FU Melee ATK #2', logs });
      if (hit2 && target.hp > 0) {
        resolveEnemyAttack(sickle, target, dicePool, { label: 'FU Melee ATK #3', logs });
      }
    }
    return;
  }

  // Branch 2: Is there an opponent within Range 4?
  const range4Opps = livingAdv.filter((a) => chebyshevDist(sickle, a) <= 4).sort(byNearest);
  if (range4Opps.length > 0) {
    const rangedTarget = range4Opps[0];
    logs.push(`  Branch 2: Opponent within Range 4 → Ranged 4 ATK vs ${rangedTarget.name}`);
    resolveEnemyAttack(sickle, rangedTarget, dicePool, { label: 'Ranged 4 ATK', logs });

    // THEN: MOVE to be adjacent to opponent with most Damage within movement range
    const opts = { ignoreTerrainCost: true, ignoreAllies: true, isEnemy: true };
    const { validEnds } = computeReachable(sickle, 6, state, opts);
    const livingAfter = state.adventurers.filter((a) => a.hp > 0 && a.col !== null).sort(byMostDamage);
    let movedToAdj = null;
    for (const cand of livingAfter) {
      const adjCells = validEnds.filter((c) => chebyshevDist(c, cand) <= 1);
      if (adjCells.length > 0) {
        adjCells.sort((a, b) => a.cost - b.cost);
        sickle.col = adjCells[0].col;
        sickle.row = adjCells[0].row;
        movedToAdj = cand;
        break;
      }
    }
    if (movedToAdj) {
      logs.push(`  THEN: Moved adjacent to ${movedToAdj.name} at (${sickle.col},${sickle.row}) → Melee ATK + FU: Poison (Force 9)`);
      const hit = resolveEnemyAttack(sickle, movedToAdj, dicePool, { label: 'Melee ATK', logs });
      if (hit && movedToAdj.hp > 0) {
        resolveForceCheck(`Cave Sickle #${sickle.number}`, movedToAdj, 9, 'Poison', logs);
      }
    } else if (livingAfter.length > 0) {
      if (moveTowardTarget(sickle, livingAfter[0], 6, state, opts)) {
        logs.push(`  THEN: Could not reach adjacent; moved toward ${livingAfter[0].name} to (${sickle.col},${sickle.row})`);
      }
    }
    return;
  }

  // Branch 3: Can it Move and Attack an opponent within Range 4?
  const opts = { ignoreTerrainCost: true, ignoreAllies: true, isEnemy: true };
  const { validEnds } = computeReachable(sickle, 6, state, opts);
  const nearest = [...livingAdv].sort(byNearest)[0];
  const cellsInRange4 = validEnds.filter((c) => chebyshevDist(c, nearest) <= 4);
  if (cellsInRange4.length > 0) {
    cellsInRange4.sort((a, b) => a.cost - b.cost);
    sickle.col = cellsInRange4[0].col;
    sickle.row = cellsInRange4[0].row;
    logs.push(`  Branch 3: Moved to (${sickle.col},${sickle.row}) within Range 4 of ${nearest.name} → Ranged 4 ATK`);
    resolveEnemyAttack(sickle, nearest, dicePool, { label: 'Ranged 4 ATK', logs });
    return;
  }

  // Fallback: Move toward nearest opponent
  if (moveTowardTarget(sickle, nearest, 6, state, opts)) {
    logs.push(`  Fallback: No opponent in range; moved toward ${nearest.name} to (${sickle.col},${sickle.row})`);
  } else {
    logs.push(`  Fallback: Could not move closer to ${nearest.name}`);
  }
}

function runGevaudanAI(gev, state, logs) {
  const livingAdv = state.adventurers.filter((a) => a.hp > 0 && a.col !== null);
  if (livingAdv.length === 0) return;

  const dicePool = ['white', 'orange'];
  const opts = { ignoreTerrainCost: false, ignoreAllies: false, isEnemy: true };
  const byNearest = (a, b) => chebyshevDist(gev, a) - chebyshevDist(gev, b);
  const byFarthest = (a, b) => chebyshevDist(gev, b) - chebyshevDist(gev, a);

  logs.push(`▶ Gevaudan #${gev.number} at (${gev.col},${gev.row}) [Dice: white+orange]`);

  // Branch 1: Is there an opponent adjacent?
  const adjOpps = livingAdv.filter((a) => chebyshevDist(gev, a) <= 1).sort(byNearest);
  if (adjOpps.length > 0) {
    const target1 = adjOpps[0];
    logs.push(`  Branch 1: Opponent adjacent → Melee ATK vs ${target1.name}`);
    resolveEnemyAttack(gev, target1, dicePool, { isGevaudan: true, label: 'Melee ATK', logs });

    // THEN: MOVE (+4 Movement = 10) to be at up to REACH 2 from farthest opponent
    const remaining = state.adventurers.filter((a) => a.hp > 0 && a.col !== null).sort(byFarthest);
    if (remaining.length > 0) {
      const farthest = remaining[0];
      const { validEnds } = computeReachable(gev, 10, state, opts);
      const reach2Cells = validEnds.filter((c) => chebyshevDist(c, farthest) <= 2);
      if (reach2Cells.length > 0) {
        reach2Cells.sort((a, b) => a.cost - b.cost);
        gev.col = reach2Cells[0].col;
        gev.row = reach2Cells[0].row;
        logs.push(`  THEN: Moved (+4 Mv) to (${gev.col},${gev.row}) within Reach 2 of farthest (${farthest.name}) → Melee ATK`);
        resolveEnemyAttack(gev, farthest, dicePool, { isGevaudan: true, label: 'Reach 2 ATK', logs });
      } else if (moveTowardTarget(gev, farthest, 10, state, opts)) {
        logs.push(`  THEN: Moved (+4 Mv) toward farthest (${farthest.name}) to (${gev.col},${gev.row})`);
      }
    }
    return;
  }

  // Branch 2: Is there an opponent within Reach 2?
  const reach2Opps = livingAdv.filter((a) => chebyshevDist(gev, a) <= 2).sort(byNearest);
  if (reach2Opps.length > 0) {
    const target = reach2Opps[0];
    logs.push(`  Branch 2: Opponent within Reach 2 → Melee ATK vs ${target.name} + FU: Pull 2, Force 11`);
    const hit = resolveEnemyAttack(gev, target, dicePool, { isGevaudan: true, label: 'Reach 2 ATK', logs });
    if (hit && target.hp > 0) {
      const failed = resolveForceCheck('Gevaudan', target, 11, 'PULL 2', logs);
      if (failed) {
        // Pull target up to 2 spaces toward Gevaudan
        for (let step = 0; step < 2; step++) {
          const dc = Math.sign(gev.col - target.col);
          const dr = Math.sign(gev.row - target.row);
          const nc = target.col + dc;
          const nr = target.row + dr;
          if (chebyshevDist({ col: nc, row: nr }, gev) >= 1) {
            target.col = nc;
            target.row = nr;
          }
        }
        logs.push(`  🧲 ${target.name} pulled to (${target.col},${target.row})`);
      }
    }
    return;
  }

  // Branch 3: Can it Move and Attack an opponent within Reach 2?
  const { validEnds } = computeReachable(gev, 6, state, opts);
  const nearest = [...livingAdv].sort(byNearest)[0];
  const reach2Cells = validEnds.filter((c) => chebyshevDist(c, nearest) <= 2);
  if (reach2Cells.length > 0) {
    reach2Cells.sort((a, b) => a.cost - b.cost);
    gev.col = reach2Cells[0].col;
    gev.row = reach2Cells[0].row;
    logs.push(`  Branch 3: Moved to (${gev.col},${gev.row}) within Reach 2 of ${nearest.name} → Melee ATK`);
    resolveEnemyAttack(gev, nearest, dicePool, { isGevaudan: true, label: 'Reach 2 ATK', logs });

    // THEN: Move to Reach 2 of farthest opponent within movement range (6) & Attack
    const remaining = state.adventurers.filter((a) => a.hp > 0 && a.col !== null).sort(byFarthest);
    if (remaining.length > 0) {
      const farthest = remaining[0];
      const { validEnds: ends2 } = computeReachable(gev, 6, state, opts);
      const r2Farthest = ends2.filter((c) => chebyshevDist(c, farthest) <= 2);
      if (r2Farthest.length > 0) {
        r2Farthest.sort((a, b) => a.cost - b.cost);
        gev.col = r2Farthest[0].col;
        gev.row = r2Farthest[0].row;
        logs.push(`  THEN: Moved to (${gev.col},${gev.row}) within Reach 2 of ${farthest.name} → Melee ATK`);
        resolveEnemyAttack(gev, farthest, dicePool, { isGevaudan: true, label: 'Reach 2 ATK', logs });
      }
    }
    return;
  }

  // Fallback: Move toward nearest opponent
  if (moveTowardTarget(gev, nearest, 6, state, opts)) {
    logs.push(`  Fallback: Moved toward ${nearest.name} to (${gev.col},${gev.row})`);
  } else {
    logs.push(`  Fallback: Could not move closer to ${nearest.name}`);
  }
}

function runAnimateAI(anim, state, logs) {
  const livingAdv = state.adventurers.filter((a) => a.hp > 0 && a.col !== null);
  if (livingAdv.length === 0) return;

  const dicePool = ['white', 'purple'];
  const opts = { ignoreTerrainCost: false, ignoreAllies: false, isEnemy: true };
  const byNearest = (a, b) => chebyshevDist(anim, a) - chebyshevDist(anim, b);
  const byMostDamage = (a, b) => (b.maxHp - b.hp) - (a.maxHp - a.hp) || chebyshevDist(anim, a) - chebyshevDist(anim, b);

  let chainsUsed = false;
  let cleaveUsed = false;

  logs.push(`▶ Animate #${anim.number} at (${anim.col},${anim.row}) [Dice: white+purple, Arm 3]`);

  // Branch 1: Does Animate have Damage? HEAL 2, CONTINUE DOWN
  if (anim.hp < anim.maxHp) {
    const prevHp = anim.hp;
    anim.hp = Math.min(anim.maxHp, anim.hp + 2);
    logs.push(`  Branch 1: Animate has Damage → HEAL 2 (${prevHp} → ${anim.hp}/${anim.maxHp})`);
  }

  const doAnimateAttack = (target, label, isMelee) => {
    const empower = isMelee && !cleaveUsed && chebyshevDist(anim, target) <= 1;
    if (empower) cleaveUsed = true;
    const hit = resolveEnemyAttack(anim, target, dicePool, { isAnimate: true, empower, state, label, logs });
    if (hit && !chainsUsed && target.hp > 0) {
      chainsUsed = true;
      logs.push(`  ⛓️ Chains of Perdition: FU Attack vs ${target.name}!`);
      resolveEnemyAttack(anim, target, dicePool, { isAnimate: true, empower: false, state, label: `FU ${label}`, logs });
    }
    return hit;
  };

  // Branch 2: Is there an opponent adjacent?
  const adjOpps = livingAdv.filter((a) => chebyshevDist(anim, a) <= 1).sort(byNearest);
  if (adjOpps.length > 0) {
    const target = adjOpps[0];
    logs.push(`  Branch 2: Opponent adjacent → Melee ATK vs ${target.name}`);
    doAnimateAttack(target, 'Melee ATK', true);
    // THEN: Move up to 2 spaces farther from target (no Break Attacks)
    const { validEnds } = computeReachable(anim, 2, state, opts);
    if (validEnds.length > 0) {
      validEnds.sort((a, b) => chebyshevDist(b, target) - chebyshevDist(a, target));
      if (chebyshevDist(validEnds[0], target) > chebyshevDist(anim, target)) {
        anim.col = validEnds[0].col;
        anim.row = validEnds[0].row;
        logs.push(`  THEN: Moved farther from ${target.name} to (${anim.col},${anim.row})`);
      }
    }
    return;
  }

  // Branch 3: Is there an opponent within SOI (5)?
  const soiOpps = livingAdv.filter((a) => chebyshevDist(anim, a) <= 5).sort(byNearest);
  if (soiOpps.length > 0) {
    const spellTarget = soiOpps.find((a) => !(a.effects || []).includes('Darkness')) || soiOpps[0];
    logs.push(`  Branch 3: Opponent within SOI → Cast SPELL 6 vs ${spellTarget.name} (Darkness)`);
    resolveForceCheck(`Animate #${anim.number}`, spellTarget, 6, 'Darkness', logs);

    const r4Opps = state.adventurers.filter((a) => a.hp > 0 && a.col !== null && chebyshevDist(anim, a) <= 4);
    if (r4Opps.length > 0) {
      const darkTarget = r4Opps.find((a) => (a.effects || []).includes('Darkness')) || r4Opps[0];
      doAnimateAttack(darkTarget, 'Ranged 4 ATK', false);
    }

    const nearest = state.adventurers.filter((a) => a.hp > 0 && a.col !== null).sort(byNearest)[0];
    if (nearest && moveTowardTarget(anim, nearest, 6, state, opts)) {
      logs.push(`  THEN: Moved toward ${nearest.name} to (${anim.col},${anim.row})`);
    }
    const adjAfter = state.adventurers.filter((a) => a.hp > 0 && a.col !== null && chebyshevDist(anim, a) <= 1).sort(byMostDamage);
    if (adjAfter.length > 0) {
      doAnimateAttack(adjAfter[0], 'Melee ATK', true);
    }
    return;
  }

  // Branch 4: Can it Move and Attack an opponent within Range 4?
  const { validEnds } = computeReachable(anim, 6, state, opts);
  const nearest = [...livingAdv].sort(byNearest)[0];
  const r4Cells = validEnds.filter((c) => chebyshevDist(c, nearest) <= 4);
  if (r4Cells.length > 0) {
    r4Cells.sort((a, b) => a.cost - b.cost);
    anim.col = r4Cells[0].col;
    anim.row = r4Cells[0].row;
    logs.push(`  Branch 4: Moved to (${anim.col},${anim.row}) within Range 4 of ${nearest.name} → Ranged 4 ATK`);
    doAnimateAttack(nearest, 'Ranged 4 ATK', false);
    return;
  }

  if (moveTowardTarget(anim, nearest, 6, state, opts)) {
    logs.push(`  Fallback: Moved toward ${nearest.name} to (${anim.col},${anim.row})`);
  }
}

function pushFigure(source, target, spaces, state, logs) {
  const imp = new Set(state.encounter.impassable);
  const isOccupied = (c, r) =>
    state.adventurers.some((a) => a.hp > 0 && a.col === c && a.row === r) ||
    state.enemies.some((e) => e.hp > 0 && e.col === c && e.row === r);

  let moved = 0;
  for (let s = 0; s < spaces; s++) {
    const dc = Math.sign(target.col - source.col);
    const dr = Math.sign(target.row - source.row);
    const nc = target.col + dc;
    const nr = target.row + dr;
    if (nc < 0 || nc >= state.encounter.gridCols || nr < 0 || nr >= state.encounter.gridRows) break;
    if (imp.has(`${nc},${nr}`) || isOccupied(nc, nr)) break;
    target.col = nc;
    target.row = nr;
    moved++;
  }
  if (moved > 0) {
    logs.push(`  💨 ${target.name} pushed ${moved} space(s) to (${target.col},${target.row})`);
  }
}

function addWaterToken(col, row, state, logs) {
  const key = `${col},${row}`;
  if (col < 0 || col >= state.encounter.gridCols || row < 0 || row >= state.encounter.gridRows) return;
  if (state.encounter.impassable.includes(key)) return;
  if (!state.encounter.water.includes(key)) {
    state.encounter.water.push(key);
    logs.push(`  💧 Water Loa placed Water token at (${col},${row})`);
  }
}

function runWaterLoaAI(wloa, state, logs) {
  const livingAdv = state.adventurers.filter((a) => a.hp > 0 && a.col !== null);
  if (livingAdv.length === 0) return;

  const dicePool = ['purple', 'purple'];
  const inWaterNow = state.encounter.water.includes(`${wloa.col},${wloa.row}`);
  const opts = { ignoreTerrainCost: true, ignoreAllies: false, isEnemy: true };
  const byNearest = (a, b) => chebyshevDist(wloa, a) - chebyshevDist(wloa, b);
  const byMostDamage = (a, b) => (b.maxHp - b.hp) - (a.maxHp - a.hp) || chebyshevDist(wloa, a) - chebyshevDist(wloa, b);

  logs.push(`▶ Water Loa #${wloa.number} at (${wloa.col},${wloa.row}) [Elev ${getElevation(wloa, state)}, Dice: purple+purple]`);

  // Branch 1: Figure within SOI (5) with an Effect? Remove Negative from ally, else Positive from opponent. CONTINUE DOWN.
  const negEffects = ['Poison', 'Darkness', 'Paralyze', 'Disease', 'Wilt', 'Condemn'];
  const posEffects = ['Barrier', 'Courage', 'Haste'];
  const allyWithNeg = state.enemies.find(
    (e) => e.hp > 0 && chebyshevDist(wloa, e) <= 5 && (e.effects || []).some((ef) => negEffects.includes(ef))
  );
  if (allyWithNeg) {
    const rem = allyWithNeg.effects.find((ef) => negEffects.includes(ef));
    allyWithNeg.effects = allyWithNeg.effects.filter((ef) => ef !== rem);
    logs.push(`  Branch 1: Cleansed ${rem} from ally ${allyWithNeg.name} within SOI.`);
  } else {
    const oppWithPos = livingAdv.find(
      (a) => chebyshevDist(wloa, a) <= 5 && (a.effects || []).some((ef) => posEffects.includes(ef))
    );
    if (oppWithPos) {
      const rem = oppWithPos.effects.find((ef) => posEffects.includes(ef));
      oppWithPos.effects = oppWithPos.effects.filter((ef) => ef !== rem);
      logs.push(`  Branch 1: Stripped Positive Effect ${rem} from ${oppWithPos.name} within SOI.`);
    }
  }

  // Branch 2: More than one opponent adjacent?
  const adjOpps = livingAdv.filter((a) => chebyshevDist(wloa, a) <= 1).sort(byMostDamage);
  if (adjOpps.length > 1) {
    const target = adjOpps[0];
    logs.push(`  Branch 2: >1 opponent adjacent → Melee ATK vs ${target.name} + Water on adjacent spaces`);
    const hit = resolveEnemyAttack(wloa, target, dicePool, { state, label: 'Melee ATK', logs });
    if (hit) addWaterToken(target.col, target.row, state, logs);
    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        if (dc === 0 && dr === 0) continue;
        addWaterToken(wloa.col + dc, wloa.row + dr, state, logs);
      }
    }
    if (!inWaterNow) {
      const { validEnds } = computeReachable(wloa, 6, state, opts);
      if (validEnds.length > 0) {
        validEnds.sort((a, b) => {
          const minA = Math.min(...livingAdv.map((o) => chebyshevDist(a, o)));
          const minB = Math.min(...livingAdv.map((o) => chebyshevDist(b, o)));
          return minB - minA;
        });
        wloa.col = validEnds[0].col;
        wloa.row = validEnds[0].row;
        logs.push(`  THEN: Moved farthest from opponents to (${wloa.col},${wloa.row})`);
      }
    }
    return;
  }

  // Branch 3: Opponent within SOI (5)? Cast SPELL 6 vs lowest Conviction
  const soiOpps = livingAdv.filter((a) => chebyshevDist(wloa, a) <= 5).sort(byNearest);
  if (soiOpps.length > 0) {
    const target = soiOpps[0];
    const roll = rollDicePool(['white', 'white']);
    logs.push(`  Branch 3: Opponent within SOI → Cast SPELL 6 vs ${target.name} (Conviction [${roll.results.map((r) => r.label).join(',')}] = ${roll.totalAtk})`);
    if (roll.totalAtk < 6) {
      const dmg = 2 + (6 - roll.totalAtk);
      target.hp = Math.max(0, target.hp - dmg);
      logs.push(`  🌊 Failed Conviction! Dealt ${dmg} MAGIC DMG (${target.hp}/${target.maxHp})`);
      addWaterToken(target.col, target.row, state, logs);
      if (target.hp === 0) logs.push(`  💀 ${target.name} is Defeated!`);
    } else {
      logs.push(`  ✨ ${target.name} resisted SPELL 6.`);
    }
    return;
  }

  // Branch 4: Move and Ranged 6 ATK vs lowest Total Armor
  const { validEnds } = computeReachable(wloa, 6, state, opts);
  const byLowestArmor = [...livingAdv].sort((a, b) => getEffectiveArmor(a) - getEffectiveArmor(b) || byNearest(a, b));
  const target = byLowestArmor[0];
  const r6Cells = inWaterNow
    ? validEnds.filter((c) => state.encounter.water.includes(`${c.col},${c.row}`) && chebyshevDist(c, target) <= 6)
    : validEnds.filter((c) => chebyshevDist(c, target) <= 6);
  if (r6Cells.length > 0) {
    r6Cells.sort((a, b) => a.cost - b.cost);
    wloa.col = r6Cells[0].col;
    wloa.row = r6Cells[0].row;
    logs.push(`  Branch 4: Moved to (${wloa.col},${wloa.row}) → Ranged 6 ATK vs ${target.name} (lowest Armor)`);
    const hit = resolveEnemyAttack(wloa, target, dicePool, { state, label: 'Ranged 6 ATK', logs });
    if (hit) addWaterToken(target.col, target.row, state, logs);
    return;
  }

  if (!inWaterNow && moveTowardTarget(wloa, target, 6, state, opts)) {
    logs.push(`  Fallback: Moved toward ${target.name} to (${wloa.col},${wloa.row})`);
  }
}

function runEarthLoaAI(eloa, state, logs) {
  const livingAdv = state.adventurers.filter((a) => a.hp > 0 && a.col !== null);
  if (livingAdv.length === 0) return;

  const dicePool = ['white', 'white'];
  const opts = { ignoreTerrainCost: false, ignoreAllies: false, isEnemy: true };
  const byNearest = (a, b) => chebyshevDist(eloa, a) - chebyshevDist(eloa, b);

  logs.push(`▶ Earth Loa #${eloa.number} at (${eloa.col},${eloa.row}) [Elev ${getElevation(eloa, state)}, Arm 5, Dice: white+white]`);

  // Branch 1: Another ally within SOI (5) without Barrier? Ally Gains Barrier. CONTINUE DOWN.
  const allyNeedsBarrier = state.enemies.find(
    (e) => e.id !== eloa.id && e.hp > 0 && chebyshevDist(eloa, e) <= 5 && !(e.effects || []).includes('Barrier')
  );
  if (allyNeedsBarrier) {
    allyNeedsBarrier.effects = allyNeedsBarrier.effects || [];
    allyNeedsBarrier.effects.push('Barrier');
    logs.push(`  Branch 1 (Synergy): Granted Barrier (+1 Armor) to ${allyNeedsBarrier.name} within SOI!`);
  }

  // Branch 2: More than one opponent adjacent? All adjacent dealt 2 MAGIC DMG + PUSH 3, FORCE 11. CONTINUE DOWN.
  const adjOpps = livingAdv.filter((a) => chebyshevDist(eloa, a) <= 1);
  if (adjOpps.length > 1) {
    logs.push(`  Branch 2: >1 opponent adjacent → 2 MAGIC DMG & PUSH 3 (Force 11) to all adjacent!`);
    for (const opp of adjOpps) {
      opp.hp = Math.max(0, opp.hp - 2);
      logs.push(`  🪨 ${opp.name} dealt 2 MAGIC DMG (${opp.hp}/${opp.maxHp})`);
      if (opp.hp === 0) {
        logs.push(`  💀 ${opp.name} is Defeated!`);
      } else {
        const failed = resolveForceCheck('Earth Loa', opp, 11, 'PUSH 3', logs);
        if (failed) pushFigure(eloa, opp, 3, state, logs);
      }
    }
  }

  // Branch 3: Move & Attack within Reach 2
  const aliveNow = state.adventurers.filter((a) => a.hp > 0 && a.col !== null).sort(byNearest);
  if (aliveNow.length === 0) return;
  const nearest = aliveNow[0];
  if (chebyshevDist(eloa, nearest) <= 2) {
    logs.push(`  Branch 3: ${nearest.name} within Reach 2 → Melee ATK + FU: PUSH 2 & Paralyze (Force 11)`);
    const hit = resolveEnemyAttack(eloa, nearest, dicePool, { state, label: 'Reach 2 ATK', logs });
    if (hit && nearest.hp > 0) {
      const failed = resolveForceCheck('Earth Loa', nearest, 11, 'Paralyze', logs);
      if (failed) pushFigure(eloa, nearest, 2, state, logs);
    }
    return;
  }

  const { validEnds } = computeReachable(eloa, 4, state, opts);
  const r2Cells = validEnds.filter((c) => chebyshevDist(c, nearest) <= 2);
  if (r2Cells.length > 0) {
    r2Cells.sort((a, b) => a.cost - b.cost);
    eloa.col = r2Cells[0].col;
    eloa.row = r2Cells[0].row;
    logs.push(`  Branch 3: Moved to (${eloa.col},${eloa.row}) within Reach 2 of ${nearest.name} → Melee ATK`);
    const hit = resolveEnemyAttack(eloa, nearest, dicePool, { state, label: 'Reach 2 ATK', logs });
    if (hit && nearest.hp > 0) {
      const failed = resolveForceCheck('Earth Loa', nearest, 11, 'Paralyze', logs);
      if (failed) pushFigure(eloa, nearest, 2, state, logs);
    }
    return;
  }

  if (moveTowardTarget(eloa, nearest, 4, state, opts)) {
    logs.push(`  Otherwise: Moved toward ${nearest.name} to (${eloa.col},${eloa.row})`);
  }
}

function runMerkHoundAI(mh, state, logs) {
  const livingAdv = state.adventurers.filter((a) => a.hp > 0 && a.col !== null);
  if (livingAdv.length === 0) return;

  const db = ENEMY_AI_DB.enemies.merk_hound;
  const dicePool = db.stats.combatDice; // ['teal', 'red']
  const inWaterNow = state.encounter.water.includes(`${mh.col},${mh.row}`);
  const mv = inWaterNow ? db.stats.movement + 2 : db.stats.movement;
  const otherMerkInSOI = state.enemies.filter(
    (e) => e.typeId === 'merk_hound' && e.id !== mh.id && e.hp > 0 && chebyshevDist(e, mh) <= 5
  ).length;
  const merkBoundBonus = otherMerkInSOI * 2;
  const opts = { ignoreTerrainCost: true, ignoreAllies: false, isEnemy: true };
  const byNearest = (a, b) => chebyshevDist(mh, a) - chebyshevDist(mh, b);
  const byMostDamage = (a, b) => (b.maxHp - b.hp) - (a.maxHp - a.hp) || chebyshevDist(mh, a) - chebyshevDist(mh, b);

  logs.push(`▶ Merk Hound #${mh.number} at (${mh.col},${mh.row}) [Mv ${mv}${inWaterNow ? ' (Aquatic +2)' : ''}, MerkBound +${merkBoundBonus}, Dice: teal+red]`);

  const doMerkAttack = (target, label, extraAP = 0) => {
    const roll = rollDicePool(dicePool);
    const diceSummary = roll.results.map((r) => `${r.name}:${r.label}`).join(', ');
    let atkMod = 0;
    if ((mh.effects || []).includes('Darkness')) atkMod -= 1;
    if (getElevation(mh, state) > getElevation(target, state)) atkMod += 1;
    if (state.encounter.difficult.includes(`${target.col},${target.row}`)) atkMod -= 1;
    const finalAtk = roll.totalAtk + atkMod;
    if (finalAtk < target.defense) {
      logs.push(`  🎲 ${label} vs ${target.name} (Def ${target.defense}): [${diceSummary}] = ${finalAtk} → MISS`);
      return false;
    }
    const hitDiff = finalAtk - target.defense;
    const symDmg = roll.shields * 1 + merkBoundBonus;
    const effArm = Math.max(0, getEffectiveArmor(target) - extraAP);
    const dmg = Math.max(0, hitDiff + symDmg - effArm);
    target.hp = Math.max(0, target.hp - dmg);
    logs.push(`  🎲 ${label} vs ${target.name} (Def ${target.defense}): [${diceSummary}] = ${finalAtk} → HIT! (Diff ${hitDiff} + Sym/Bound ${symDmg} - Arm ${effArm} = ${dmg} DMG; HP: ${target.hp}/${target.maxHp})`);
    if (target.hp === 0) {
      logs.push(`  💀 ${target.name} is Defeated!`);
    } else if (roll.bursts > 0) {
      resolveForceCheck(`Merk Hound #${mh.number}`, target, 12, 'Paralyze', logs);
    }
    return true;
  };

  // Branch 1: Opponent within Range 8? Ranged 8 ATK vs highest Total Armor (+4 AP). CONTINUE DOWN.
  const r8Opps = livingAdv.filter((a) => chebyshevDist(mh, a) <= 8);
  if (r8Opps.length > 0) {
    const highArm = [...r8Opps].sort((a, b) => getEffectiveArmor(b) - getEffectiveArmor(a) || byNearest(a, b))[0];
    logs.push(`  Branch 1: Opponent within Range 8 → Ranged 8 ATK (+4 AP) vs ${highArm.name}`);
    doMerkAttack(highArm, 'Ranged 8 ATK', 4);
  }

  const aliveAfter = state.adventurers.filter((a) => a.hp > 0 && a.col !== null);
  if (aliveAfter.length === 0) return;

  // Branch 2: Can it Move and Attack multiple opponents?
  const { validEnds } = computeReachable(mh, mv, state, opts);
  const candidateCells = inWaterNow
    ? validEnds.filter((c) => state.encounter.water.includes(`${c.col},${c.row}`))
    : validEnds;
  let bestMulti = null;
  let bestCount = 1;
  for (const c of candidateCells) {
    const cnt = aliveAfter.filter((a) => chebyshevDist(c, a) <= 1).length;
    if (cnt > bestCount) {
      bestCount = cnt;
      bestMulti = c;
    }
  }
  if (bestMulti) {
    mh.col = bestMulti.col;
    mh.row = bestMulti.row;
    const adjList = aliveAfter.filter((a) => chebyshevDist(mh, a) <= 1);
    logs.push(`  Branch 2: Moved to (${mh.col},${mh.row}) adjacent to ${adjList.length} opponents → Melee ATK each`);
    for (const opp of adjList) doMerkAttack(opp, 'Melee ATK');
    return;
  }

  // Branch 3: Can it Move and Attack an opponent (most Damage)?
  const sortedDmg = [...aliveAfter].sort(byMostDamage);
  for (const cand of sortedDmg) {
    const adjCells = candidateCells.filter((c) => chebyshevDist(c, cand) <= 1);
    if (adjCells.length > 0) {
      adjCells.sort((a, b) => a.cost - b.cost);
      mh.col = adjCells[0].col;
      mh.row = adjCells[0].row;
      logs.push(`  Branch 3: Moved adjacent to ${cand.name} (most Damage) at (${mh.col},${mh.row}) → Melee ATK`);
      doMerkAttack(cand, 'Melee ATK');
      return;
    }
  }

  const nearest = [...aliveAfter].sort(byNearest)[0];
  if (!inWaterNow && moveTowardTarget(mh, nearest, mv, state, opts)) {
    logs.push(`  Fallback: Moved toward ${nearest.name} to (${mh.col},${mh.row})`);
  }
}

function runWardenAI(w, state, logs) {
  const livingAdv = () => state.adventurers.filter((a) => a.hp > 0 && a.col !== null);
  if (livingAdv().length === 0) return;

  const db = ENEMY_AI_DB.enemies.warden;
  const dicePool = db.stats.combatDice; // ['white', 'orange', 'black']
  const opts = { ignoreTerrainCost: false, ignoreAllies: false, isEnemy: true };
  const byNearest = (a, b) => chebyshevDist(w, a) - chebyshevDist(w, b);

  logs.push(`▶ The Warden at (${w.col},${w.row}) [BOSS, HP ${w.hp}/${w.maxHp}, Dice: white+orange+black]`);

  const doWardenAtk = (target, label) => {
    const roll = rollDicePool(dicePool);
    const diceSummary = roll.results.map((r) => `${r.name}:${r.label}`).join(', ');
    let atkMod = 0;
    if ((w.effects || []).includes('Darkness')) atkMod -= 1;
    if (getElevation(w, state) > getElevation(target, state)) atkMod += 1;
    if (state.encounter.difficult.includes(`${target.col},${target.row}`)) atkMod -= 1;
    const finalAtk = roll.totalAtk + atkMod;
    if (finalAtk < target.defense) {
      logs.push(`  🎲 ${label} vs ${target.name} (Def ${target.defense}): [${diceSummary}] = ${finalAtk} → MISS`);
      return false;
    }
    const hitDiff = finalAtk - target.defense;
    const symDmg = roll.shields * 1 + roll.bursts * 2;
    const effArm = getEffectiveArmor(target);
    const dmg = Math.max(0, hitDiff + symDmg - effArm);
    target.hp = Math.max(0, target.hp - dmg);
    logs.push(`  🎲 ${label} vs ${target.name} (Def ${target.defense}): [${diceSummary}] = ${finalAtk} → HIT! (Diff ${hitDiff} + Sym ${symDmg} - Arm ${effArm} = ${dmg} DMG; HP: ${target.hp}/${target.maxHp})`);
    if (target.hp === 0) logs.push(`  💀 ${target.name} is Defeated!`);
    return true;
  };

  // Branch 1: Can Move toward nearest opponent? MOVE. CONTINUE DOWN.
  const nearest1 = [...livingAdv()].sort(byNearest)[0];
  if (nearest1 && moveTowardTarget(w, nearest1, db.stats.movement, state, opts)) {
    logs.push(`  Branch 1: Moved toward ${nearest1.name} to (${w.col},${w.row})`);
  }

  // Branch 2: Is there an opponent adjacent? Melee ATK, THEN move up to 2 farther staying within Reach 3. CONTINUE DOWN.
  const adj = livingAdv().filter((a) => chebyshevDist(w, a) <= 1).sort(byNearest);
  if (adj.length > 0) {
    const target = adj[0];
    logs.push(`  Branch 2: Opponent adjacent (${target.name}) → Melee ATK`);
    doWardenAtk(target, 'Melee ATK');
    if (target.hp > 0) {
      const { validEnds } = computeReachable(w, 2, state, opts);
      const r3Far = validEnds.filter((c) => chebyshevDist(c, target) <= 3 && chebyshevDist(c, target) > chebyshevDist(w, target));
      if (r3Far.length > 0) {
        r3Far.sort((a, b) => chebyshevDist(b, target) - chebyshevDist(a, target));
        w.col = r3Far[0].col;
        w.row = r3Far[0].row;
        logs.push(`  THEN: Stepped back to (${w.col},${w.row}) staying within Reach 3`);
      }
    }
  }

  // Branch 3: Opponent within Reach 3? Melee ATK + FU: PULL 3, FORCE 10. CONTINUE DOWN.
  const r3 = livingAdv().filter((a) => chebyshevDist(w, a) <= 3).sort(byNearest);
  if (r3.length > 0) {
    const target = r3[0];
    logs.push(`  Branch 3: Opponent within Reach 3 (${target.name}) → Reach 3 ATK + FU: PULL 3 (Force 10)`);
    const hit = doWardenAtk(target, 'Reach 3 ATK');
    if (hit && target.hp > 0) {
      const failed = resolveForceCheck('The Warden', target, 10, 'PULL 3', logs);
      if (failed) {
        for (let step = 0; step < 3; step++) {
          const dc = Math.sign(w.col - target.col);
          const dr = Math.sign(w.row - target.row);
          const nc = target.col + dc;
          const nr = target.row + dr;
          if (chebyshevDist({ col: nc, row: nr }, w) >= 1 && !state.encounter.impassable.includes(`${nc},${nr}`)) {
            target.col = nc;
            target.row = nr;
          }
        }
        logs.push(`  🧲 ${target.name} pulled to (${target.col},${target.row})`);
      }
    }
  }

  // Branch 5 (note: Branch 4 triggers if an opponent failed Conviction earlier this turn): Cast SPELL 6 vs all SOI -> Darkness
  let anyFailedConv = false;
  const soiOpps = livingAdv().filter((a) => chebyshevDist(w, a) <= 5);
  if (soiOpps.length > 0) {
    logs.push(`  Branch 5: Cast SPELL 6 (Darkness) against ${soiOpps.length} opponent(s) within SOI`);
    for (const opp of soiOpps) {
      if (resolveForceCheck('The Warden', opp, 6, 'Darkness', logs)) {
        anyFailedConv = true;
      }
    }
    // Branch 4 retroactive/follow-up check if any opponent failed Conviction this turn
    if (anyFailedConv) {
      const r3Now = livingAdv().filter((a) => chebyshevDist(w, a) <= 3).sort(byNearest);
      if (r3Now.length > 0) {
        logs.push(`  Branch 4: Opponent failed Conviction this turn → Bonus Melee ATK vs ${r3Now[0].name}`);
        doWardenAtk(r3Now[0], 'Bonus ATK');
      }
    }
  }
}

export function checkRumbleSpecialRules(figure, prevPos, state, logs, isAdventurer = true) {
  if (state.encounter.id !== 'rumble' || !figure || figure.hp <= 0) return;
  const tok = state.encounter.tokens;
  if (!tok) return;

  // 1. Perilous Walkway (UM66: (2,3), (3,3))
  const walkway = state.encounter.perilousWalkway || [];
  const prevKey = prevPos ? `${prevPos.col},${prevPos.row}` : null;
  const curKey = `${figure.col},${figure.row}`;
  if ((prevKey && prevKey !== curKey && walkway.includes(prevKey)) || walkway.includes(curKey)) {
    const checkCell = walkway.includes(curKey) ? curKey : prevKey;
    if (!state.encounter.dangerous.includes(checkCell)) {
      if (isAdventurer) {
        const r = rollDicePool(['white', 'white']);
        if (r.totalAtk < 10) {
          state.encounter.dangerous.push(checkCell);
          logs.push(`  ⚠️ PERILOUS WALKWAY (${checkCell}): ${figure.name} failed Agility 10 (${r.totalAtk}) → Space became DANGEROUS!`);
        } else {
          logs.push(`  🪜 PERILOUS WALKWAY (${checkCell}): ${figure.name} passed Agility 10 (${r.totalAtk}).`);
        }
      } else {
        const r = rollDicePool(['black']);
        if (r.skulls > 0) {
          state.encounter.dangerous.push(checkCell);
          logs.push(`  ⚠️ PERILOUS WALKWAY (${checkCell}): ${figure.name} rolled 💀 → Space became DANGEROUS!`);
        }
      }
    }
  }

  if (!isAdventurer) return;

  // 2. Blue Objective: First Adventurer entering Tile UM44 (cols 6..11, rows 0..5)
  if (!tok.blueObjective.triggered && figure.col >= 6 && figure.col <= 11 && figure.row >= 0 && figure.row <= 5) {
    tok.blueObjective.triggered = true;
    const pres = rollDicePool(['white', 'white']);
    logs.push(`  📘 BLUE OBJECTIVE (UM44): ${figure.name} entered UM44! Presence 12 Check: ${pres.totalAtk} → ${pres.totalAtk >= 12 ? 'PASSED (A: Animate braces)' : 'FAILED (B: Animate charges!)'}`);
    const anim2 = state.enemies.find((e) => e.id === 'anim_2' && e.hp > 0);
    if (anim2) {
      // Place Animate #2 adjacent to triggering Adventurer (or in river if charging)
      const adjSpot = [
        { col: figure.col - 1, row: figure.row },
        { col: figure.col + 1, row: figure.row },
        { col: figure.col, row: figure.row - 1 },
        { col: figure.col, row: figure.row + 1 },
      ].find(
        (s) =>
          s.col >= 0 && s.col < state.encounter.gridCols &&
          s.row >= 0 && s.row < state.encounter.gridRows &&
          !state.encounter.impassable.includes(`${s.col},${s.row}`) &&
          !state.encounter.dangerous.includes(`${s.col},${s.row}`) &&
          !state.adventurers.some((a) => a.hp > 0 && a.col === s.col && a.row === s.row) &&
          !state.enemies.some((e) => e.hp > 0 && e.col === s.col && e.row === s.row)
      );
      if (adjSpot) {
        anim2.col = adjSpot.col;
        anim2.row = adjSpot.row;
        logs.push(`  ⚡ Animate #2 ambushed adjacent to ${figure.name} at (${anim2.col},${anim2.row})!`);
      }
    }
  }

  // 3. Blue Loot (11,8): +20 Gold & Spawn Water Loa #2 on west side of UM50 (0,8)
  if (!tok.blueLoot.collected && chebyshevDist(figure, tok.blueLoot) <= 1) {
    tok.blueLoot.collected = true;
    state.gold = (state.gold || 0) + 20;
    logs.push(`  💰 BLUE LOOT collected by ${figure.name}! Party Gained +20 Gold (Total: ${state.gold}g).`);
    const spawnSpot = [{ col: 0, row: 8 }, { col: 1, row: 8 }, { col: 0, row: 9 }].find(
      (s) =>
        !state.adventurers.some((a) => a.hp > 0 && a.col === s.col && a.row === s.row) &&
        !state.enemies.some((e) => e.hp > 0 && e.col === s.col && e.row === s.row)
    );
    if (spawnSpot) {
      state.enemies.push({
        id: `wloa_spawn_${Date.now()}`,
        typeId: 'water_loa',
        number: 2,
        label: 'WL2',
        name: 'Water Loa #2',
        maxHp: 12,
        hp: 12,
        defense: 9,
        armor: 0,
        movement: 6,
        col: spawnSpot.col,
        row: spawnSpot.row,
        effects: [],
      });
      logs.push(`  🌊 BLUE LOOT Trap: Spawned Water Loa #2 in Water on west side of UM50 at (${spawnSpot.col},${spawnSpot.row})!`);
    }
  }

  // 4. Random Loot (0,2): +10 Gold & 1 Random Consumable
  if (!tok.randomLoot.collected && chebyshevDist(figure, tok.randomLoot) <= 1) {
    tok.randomLoot.collected = true;
    state.gold = (state.gold || 0) + 10;
    logs.push(`  💎 RANDOM LOOT collected by ${figure.name}! Party Gained +10 Gold & 1 Random Consumable (Total: ${state.gold}g).`);
  }

  // 5. Blue Exit (2,11): End turn on Blue Exit -> Win! (+1 XP each)
  if (figure.col === tok.blueExit.col && figure.row === tok.blueExit.row) {
    state.rumbleWon = true;
    state.xp = (state.xp || 0) + 1;
    logs.push(`  🏆 WIN CONDITION: ${figure.name} ended turn on Blue Exit (${tok.blueExit.col},${tok.blueExit.row})! Each party member Gains +1 XP!`);
  }
}

export function processEndOfRoundCurrents(state, logs) {
  const currents = state.encounter.currents;
  if (!currents) return;
  const imp = new Set(state.encounter.impassable);
  const isOccupied = (c, r) =>
    state.adventurers.some((a) => a.hp > 0 && a.col === c && a.row === r) ||
    state.enemies.some((e) => e.hp > 0 && e.col === c && e.row === r);

  const allFigures = [
    ...state.adventurers.filter((a) => a.hp > 0 && a.col !== null),
    ...state.enemies.filter((e) => e.hp > 0),
  ];

  for (const fig of allFigures) {
    // Water Loa & Merk Hound ignore Water Currents (Rulebook p.22)
    if (fig.typeId === 'water_loa' || fig.typeId === 'merk_hound') continue;
    const vec = currents[`${fig.col},${fig.row}`];
    if (!vec) continue;
    const nc = fig.col + vec[0];
    const nr = fig.row + vec[1];
    if (
      nc < 0 || nc >= state.encounter.gridCols ||
      nr < 0 || nr >= state.encounter.gridRows ||
      imp.has(`${nc},${nr}`) ||
      isOccupied(nc, nr)
    ) {
      fig.hp = Math.max(0, fig.hp - 1);
      logs.push(`  🌊 SLOW CURRENT blocked for ${fig.name} at (${fig.col},${fig.row}) → 1 IRREDUCIBLE DMG (${fig.hp}/${fig.maxHp})`);
      if (fig.hp === 0) logs.push(`  💀 ${fig.name} Defeated by Current!`);
    } else {
      fig.col = nc;
      fig.row = nr;
      logs.push(`  🌊 SLOW CURRENT pushed ${fig.name} 1 space to (${fig.col},${fig.row})`);
    }
  }
}

// Automated Adventurer Bot for Full-Battle Simulation testing (scripts Weapons, Armor, Items, & Disciplines!)
export function simulateAdventurerTurn(adv, state) {
  const logs = [];
  if (!adv || adv.hp <= 0 || adv.col === null) return logs;

  processStatusPhase(adv, logs);
  if (adv.hp <= 0) return logs;

  if ((adv.effects || []).includes('Paralyze')) {
    logs.push(`  ⚡ ${adv.name} is Paralyzed and skips Actions!`);
    adv.effects = adv.effects.filter((e) => e !== 'Paralyze');
    return logs;
  }

  const livingEnemies = () => state.enemies.filter((e) => e.hp > 0);
  if (livingEnemies().length === 0) return logs;

  // 1. Consumable Heal if low HP
  if (adv.hp <= 6) {
    const healItem = adv.items.find(
      (i) => i.consumable && !adv.usedConsumables[i.id] && (i.name.includes('Juice') || i.name.includes('Potion'))
    );
    if (healItem) {
      adv.usedConsumables[healItem.id] = true;
      const amt = healItem.name.includes('Potion') ? 5 : 3;
      adv.hp = Math.min(adv.maxHp, adv.hp + amt);
      logs.push(`  🧪 ${adv.name} used ${healItem.name} → Healed ${amt} HP (${adv.hp}/${adv.maxHp})`);
    }
  }

  // 2. Scripted Disciplines (Banished Knowledge, Mend, Euthanasia)
  const disc = adv.discipline;
  if (disc && !adv.exhaustedCards[disc.id]) {
    if (disc.id === 'banished_knowledge' && adv.sp >= 1) {
      const ally = state.adventurers.find((a) => a.hp > 0 && chebyshevDist(adv, a) <= 5 && !(a.effects || []).includes('Haste'));
      if (ally) {
        adv.sp -= 1;
        adv.exhaustedCards[disc.id] = true;
        ally.effects.push('Haste');
        logs.push(`  📜 ${adv.name} used Banished Knowledge → ${ally.name} Gains Haste!`);
      }
    } else if (disc.id === 'mend' && adv.sp >= 1) {
      const wounded = state.adventurers
        .filter((a) => a.hp > 0 && a.hp < a.maxHp && chebyshevDist(adv, a) <= 1)
        .sort((a, b) => a.hp - b.hp)[0];
      if (wounded) {
        adv.sp -= 1;
        adv.exhaustedCards[disc.id] = true;
        wounded.hp = Math.min(wounded.maxHp, wounded.hp + 3);
        logs.push(`  💚 ${adv.name} used Mend → ${wounded.name} Healed 3 HP (${wounded.hp}/${wounded.maxHp})`);
      }
    } else if (disc.id === 'euthanasia' && adv.sp >= 2) {
      const target = livingEnemies().filter((e) => chebyshevDist(adv, e) <= 5).sort((a, b) => a.hp - b.hp)[0];
      if (target) {
        adv.sp -= 2;
        adv.exhaustedCards[disc.id] = true;
        const convRoll = rollDicePool(['white', 'white']);
        if (convRoll.totalAtk < 6) {
          if (!(target.effects || []).includes('Wilt')) target.effects.push('Wilt');
          target.hp = Math.max(0, target.hp - 4);
          logs.push(`  🩸 ${adv.name} cast Euthanasia (Spell 6) on ${target.name} → Inflicted Wilt + 4 MAGIC DMG (${target.hp}/${target.maxHp})`);
          if (target.hp === 0) logs.push(`  💀 ${target.name} Defeated!`);
        } else {
          logs.push(`  🩸 ${adv.name} cast Euthanasia on ${target.name} → Resisted (${convRoll.totalAtk} >= 6)`);
        }
      }
    }
  }

  if (livingEnemies().length === 0) return logs;

  // 3. Determine Weapon Range & Dice Pool (including Combo: LIGHT -> FINESSE: RED, Armor Piercing, Backstab)
  const weapons = adv.items.filter((i) => i.slot === 'Weapon' && i.dice);
  const maxRange = Math.max(1, ...weapons.map((w) => w.range || 1));
  let dicePool = weapons.flatMap((w) => w.dice);
  const hasComboFinesseRed = weapons.some((w) => w.combo === 'light_finesse_red');
  if (hasComboFinesseRed) {
    dicePool = ['red', ...weapons.filter((w) => w.combo !== 'light_finesse_red').flatMap((w) => w.dice)];
  }
  const weaponAP = weapons.reduce((s, w) => s + (w.armorPiercing || 0), 0);
  const hasBackstab = weapons.some((w) => w.backstab);

  // 4. Move into optimal range or Rumble Objective/Loot/Exit (1 SP)
  let enemies = livingEnemies().sort((a, b) => chebyshevDist(adv, a) - chebyshevDist(adv, b));
  let target = enemies[0];
  let moveGoal = target;
  let desiredRange = maxRange;

  if (state.encounter.id === 'rumble' && state.encounter.tokens) {
    const tok = state.encounter.tokens;
    if ((adv.id === 'zeke' || adv.id === 'nightingale') && !tok.blueLoot.collected) {
      moveGoal = tok.blueLoot;
      desiredRange = 0;
    } else if (adv.id === 'zeke' && !tok.blueObjective.triggered) {
      moveGoal = tok.blueObjective;
      desiredRange = 0;
    } else if (adv.id === 'zeke' || adv.id === 'nightingale') {
      moveGoal = tok.blueExit;
      desiredRange = 0;
    }
  }

  if (chebyshevDist(adv, moveGoal) > desiredRange && adv.sp >= 1) {
    const prevPos = { col: adv.col, row: adv.row };
    const { validEnds } = computeReachable(adv, adv.movement, state, { ignoreTerrainCost: false, ignoreAllies: false, isEnemy: false });
    if (validEnds.length > 0) {
      const distMap = computeDistMapFrom(moveGoal, state, { ignoreTerrainCost: false, ignoreAllies: false, isEnemy: false });
      validEnds.sort((a, b) => (distMap.get(`${a.col},${a.row}`) ?? 99) - (distMap.get(`${b.col},${b.row}`) ?? 99));
      const best = validEnds[0];
      if ((distMap.get(`${best.col},${best.row}`) ?? 99) < (distMap.get(`${adv.col},${adv.row}`) ?? 99)) {
        adv.sp -= 1;
        adv.col = best.col;
        adv.row = best.row;
        logs.push(`  👣 ${adv.name} moved to (${adv.col},${adv.row}) [Elev ${getElevation(adv, state)}] (SP ${adv.sp})`);
        checkRumbleSpecialRules(adv, prevPos, state, logs, true);
      }
    }
  } else {
    checkRumbleSpecialRules(adv, null, state, logs, true);
  }

  // 5. Attack target within weapon Range (2 SP) + Optional Empower (Captain's Hammer Exhaust)
  const inRange = livingEnemies()
    .filter((e) => chebyshevDist(adv, e) <= maxRange && hasElevationLoS(adv, e, state))
    .sort((a, b) => a.hp - b.hp);
  if (inRange.length > 0 && adv.sp >= 2 && dicePool.length > 0) {
    target = inRange[0];
    adv.sp -= 2;

    // Script Captain's Hammer / Rhamsted Shield Exhaust: EMPOWER
    const empowerItem = adv.items.find((i) => i.empowerExhaust && !adv.exhaustedCards[i.id]);
    let empowered = false;
    if (empowerItem) {
      adv.exhaustedCards[empowerItem.id] = true;
      empowered = true;
      dicePool = [...dicePool, 'black'];
    }

    const flanked = state.adventurers.some((other) => other.id !== adv.id && other.hp > 0 && chebyshevDist(other, target) <= 1);
    const elevBonus = getElevation(adv, state) > getElevation(target, state) ? 1 : 0;
    const hindPenalty = state.encounter.difficult.includes(`${target.col},${target.row}`) ? -1 : 0;
    const darkPenalty = (adv.effects || []).includes('Darkness') ? -1 : 0;
    const atkBonus = (flanked ? 2 : 0) + elevBonus + hindPenalty + darkPenalty;

    let effectiveDef = target.defense;
    const inWater = state.encounter.water.includes(`${target.col},${target.row}`);
    if (target.typeId === 'gevaudan' && !state.gevaudanDodgedThisTurn && !inWater) {
      state.gevaudanDodgedThisTurn = true;
      const dRoll = rollDicePool(['black']);
      const bonusDef = dRoll.skulls > 0 ? 0 : dRoll.shields;
      effectiveDef += bonusDef;
    }

    const roll = rollDicePool(dicePool);
    if (empowered && roll.skulls > 0) {
      logs.push(`  ⚔️ ${adv.name} (EMPOWERED) vs ${target.name}: Rolled 💀 → Auto-MISS!`);
      return logs;
    }

    const finalAtk = roll.totalAtk + atkBonus;
    if (finalAtk >= effectiveDef) {
      const hitDiff = finalAtk - effectiveDef;
      const symDmg = Math.floor(roll.shields / 2) * 2 + (roll.bursts || 0);
      const backstabDmg = hasBackstab && flanked ? 2 : 0;
      const effArmor = Math.max(0, getEffectiveArmor(target) - weaponAP);
      const wiltBonus = (target.effects || []).includes('Wilt') ? 2 : 0;
      const dmg = Math.max(0, hitDiff + symDmg + backstabDmg + wiltBonus - effArmor);
      target.hp = Math.max(0, target.hp - dmg);
      const tags = [
        flanked ? 'Flank+2' : '',
        elevBonus ? 'Elev+1' : '',
        empowered ? 'Empower' : '',
        weaponAP ? `AP${weaponAP}` : '',
        backstabDmg ? 'Backstab+2' : '',
      ].filter(Boolean).join(',');
      logs.push(
        `  ⚔️ ${adv.name}${tags ? ` [${tags}]` : ''} hit ${target.name} (${finalAtk} vs Def ${effectiveDef}) for ${dmg} DMG! (${target.hp}/${target.maxHp})`
      );
      if (target.hp === 0) logs.push(`  💀 ${target.name} Defeated!`);
    } else {
      logs.push(`  ⚔️ ${adv.name} missed ${target.name} (${finalAtk} vs Def ${effectiveDef})`);
    }
  }

  return logs;
}
