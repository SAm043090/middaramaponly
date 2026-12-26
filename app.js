import { DICE_DEFS } from './data/gameData.js?v=20261211i';
import { TILE_BY_ID, TILE_LIBRARY, rotateMatrix } from './data/tileLibrary.js?v=20261211o';
import { RULES_REF_ENTRIES, RULES_REF_TABS } from './data/rulesRefDB.js?v=20261211i';
import {
  ADVENTURER_ROSTER,
  BOARD_TOKEN_DEFS,
  MONSTER_CATALOG,
  MONSTERS_BY_ID,
  TERRAIN_BRUSHES,
  createBlankBoard,
} from './data/monstersDB.js?v=20261218a';
import {
  buildMonsterActivationPlan,
  canPlaceAnchor,
  chebyshev,
  computeAdventurerLineOfSight,
  computeAdventurerMoveRange,
  computeDisplacement,
  computeMonsterLineOfSight,
  computeMonsterThreatRanges,
  getFootprintCells,
  rollDicePool,
} from './ai/monsterSim.js?v=20261216a';

const findAdvRosterDef = (id) => ADVENTURER_ROSTER.find((a) => a.id === id);

const STORAGE_KEY = 'middara_tablet_battlefield_v1';
const SAVED_MAPS_KEY = 'middara_tablet_saved_maps_v1';

const ALL_EFFECTS = [
  'Poison', 'Wilt', 'Disease', 'Darkness', 'Paralyze', 'Condemn',
  'Barrier', 'Courage', 'Haste', 'Dodge', 'Priority Target', 'Heavy',
];

const DIE_ORDER = ['white', 'teal', 'green', 'blue', 'purple', 'orange', 'red', 'grey', 'black'];
const DIE_SHORT_CODE = {
  white: 'W',
  teal: 'T',
  green: 'G',
  blue: 'Bu',
  purple: 'P',
  orange: 'O',
  red: 'R',
  grey: 'Gy',
  black: 'Bk',
};

function recomputeRollSummary(results) {
  return {
    results,
    totalAtk: results.reduce((s, r) => s + (r.atk || 0), 0),
    shields: results.reduce((s, r) => s + (r.shields || 0), 0),
    books: results.reduce((s, r) => s + (r.books || 0), 0),
    bursts: results.reduce((s, r) => s + (r.bursts || 0), 0),
    skulls: results.filter((r) => r.skull).length,
  };
}

function nextUid(prefix = 'fig') {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

function makeFigureFromMonster(defId, col, row) {
  const def = MONSTERS_BY_ID[defId];
  if (!def) return null;
  return {
    id: nextUid('mon'),
    team: 'monster',
    defId: def.id,
    name: def.name,
    subtitle: def.subtitle || def.tier,
    cardFront: def.cardFront,
    cardBack: def.cardBack,
    size: { ...(def.size || { w: 1, h: 1 }) },
    maxHp: def.stats.hp || 12,
    hp: def.stats.hp || 12,
    defense: def.stats.defense || 10,
    armor: def.stats.armor || 0,
    movement: def.stats.movement ?? 4,
    soi: def.soi || 5,
    combatDice: [...(def.stats.combatDice || ['white'])],
    conviction: [...(def.stats.conviction || ['white'])],
    casting: def.stats.casting ? [...def.stats.casting] : null,
    burrowed: false,
    effects: [],
    col,
    row,
  };
}

function makeFigureFromAdv(advDef, col, row) {
  return {
    id: nextUid('adv'),
    team: 'adv',
    defId: advDef.id,
    name: advDef.name,
    fullName: advDef.fullName,
    color: advDef.color,
    thumb: advDef.thumb || advDef.cardFront,
    cardFront: advDef.cardFront,
    cardBack: advDef.cardBack,
    size: { w: 1, h: 1 },
    maxHp: advDef.hp || 12,
    hp: advDef.hp || 12,
    defense: advDef.defense || 7,
    armor: advDef.armor || 0,
    movement: advDef.movement || 6,
    conviction: [...(advDef.conviction || ['white', 'purple'])],
    casting: advDef.casting ? [...advDef.casting] : null,
    effects: [],
    col,
    row,
  };
}

// ==================== BOARD MODEL (terrain lists, elevation 1-4, placed tiles) ====================
const BOARD_TERRAIN_LISTS = ['voidCells', 'impassable', 'difficult', 'water', 'dangerous', 'muck', 'special', 'chasm', 'start', 'exit'];
const TILE_TERRAIN_TO_LIST = { obstructing: 'impassable', hindering: 'difficult', water: 'water', dangerous: 'dangerous', muck: 'muck', special: 'special' };

function normalizeBoard(b) {
  if (!b) return b;
  for (const k of BOARD_TERRAIN_LISTS) if (!Array.isArray(b[k])) b[k] = [];
  if (!b.elev || typeof b.elev !== 'object' || Array.isArray(b.elev)) b.elev = {};
  if (Array.isArray(b.elevation2)) {
    for (const k of b.elevation2) if (!b.elev[k]) b.elev[k] = 2; // legacy single high-ground list
  }
  b.elevation2 = [];
  if (!Array.isArray(b.tiles)) b.tiles = [];
  return b;
}

function createSampleState() {
  const board = createBlankBoard(12, 12, '12×12 Arena');
  board.impassable = ['4,4', '5,4', '7,6', '7,7'];
  board.water = ['2,5', '2,6', '3,5', '3,6'];
  board.difficult = ['6,3', '8,3'];
  board.elevation2 = ['8,8', '9,8'];
  board.dangerous = ['1,3'];
  board.tokens = [{ id: nextUid('tok'), type: 'Water', col: 3, row: 6 }];
  normalizeBoard(board);

  const figures = [
    makeFigureFromAdv(ADVENTURER_ROSTER[0], 5, 9), // Nightingale
    { ...makeFigureFromAdv(ADVENTURER_ROSTER[1], 6, 8), hp: 7, effects: ['Darkness'] }, // Zeke damaged
    makeFigureFromAdv(ADVENTURER_ROSTER[2], 3, 9), // Remi
    makeFigureFromAdv(ADVENTURER_ROSTER[3], 8, 9), // Rook
    makeFigureFromMonster('cave_sickle_1', 6, 7), // Adjacent to Zeke -> triggers triple FU attack chain!
    makeFigureFromMonster('gevaudan_1', 4, 6),
    makeFigureFromMonster('animate_1', 3, 4),
    makeFigureFromMonster('water_loa_1', 2, 5),
  ];

  return {
    mode: 'sim', // 'map' | 'deploy' | 'sim'
    board,
    figures,
    selectedFigureId: 'mon_sample',
    activeTab: 'ai', // 'ai' | 'edit' | 'log'
    showCoords: true,
    showSOI: true,
    snap6x6: true,
    activatedIds: [],
    mapBrush: 'stamp_6x6',
    mapTile: null,
    tilePanelOpen: false,
    tileSearch: '',
    brushSize: 1,
    deployTab: 'core', // 'core' | 'esper' | 'boss' | 'adv' | 'token'
    deploySearch: '',
    deploySelection: { kind: 'move', defId: null },
    activePlan: null,
    hoverBoxPos: null,
    dicePool: ['purple', 'purple'],
    diceRollResult: null,
    dicePoolLabel: 'Manual Dice Pool',
    mapZoom: 1,
    logs: [
      '⚔️ Middara Monster AI Simulator ready.',
      '🤖 Click any Monster to simulate its move/skill/FU chain • Drag any miniature to move it!',
    ],
  };
}

let state = loadState();
let undoStack = [];
let isPaintingMap = false;
let suppressFigClickUntil = 0;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.board && Array.isArray(parsed.figures)) {
        parsed.activePlan = null;
        normalizeBoard(parsed.board);
        if (parsed.mapTile === undefined) parsed.mapTile = null;
        if (parsed.tilePanelOpen === undefined) parsed.tilePanelOpen = false;
        if (parsed.tileSearch === undefined) parsed.tileSearch = '';
        if (!TERRAIN_BRUSHES.some((t) => t.id === parsed.mapBrush)) parsed.mapBrush = 'stamp_6x6';
        parsed.showCoords = true;
        parsed.showSOI = true;
        if (!Array.isArray(parsed.board.voidCells)) parsed.board.voidCells = [];
        if (!Array.isArray(parsed.activatedIds)) parsed.activatedIds = [];
        if (parsed.snap6x6 === undefined) parsed.snap6x6 = true;
        if (!Array.isArray(parsed.dicePool)) parsed.dicePool = ['purple', 'purple'];
        if (parsed.diceRollResult === undefined) parsed.diceRollResult = null;
        if (!parsed.dicePoolLabel) parsed.dicePoolLabel = 'Manual Dice Pool';
        return parsed;
      }
    }
  } catch {
    // ignore corrupt saved state
  }
  const init = createSampleState();
  init.selectedFigureId = init.figures.find((f) => f.team === 'monster')?.id || null;
  return init;
}

function saveState() {
  try {
    const toSave = { ...state, activePlan: null };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(toSave));
  } catch {
    // ignore storage quota errors
  }
}

function addLog(msg) {
  const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  state.logs.unshift(`[${ts}] ${msg}`);
  if (state.logs.length > 80) state.logs.length = 80;
}

function pushUndoSnapshot() {
  undoStack.push({
    figures: JSON.parse(JSON.stringify(state.figures)),
    board: JSON.parse(JSON.stringify(state.board)),
    activePlan: state.activePlan ? JSON.parse(JSON.stringify(state.activePlan)) : null,
  });
  if (undoStack.length > 30) undoStack.shift();
}

function popUndoSnapshot() {
  if (!undoStack.length) return;
  const snap = undoStack.pop();
  state.figures = snap.figures;
  state.board = snap.board;
  state.activePlan = snap.activePlan;
  addLog('↩ Undid last step.');
  saveState();
  renderAll();
}

// ==================== ZOOM LIGHTBOX / MODALS ====================
let zoomState = { title: '', sub: '', front: '', back: '', showingBack: false, list: [], idx: -1 };

function syncZoomView() {
  const titleEl = document.getElementById('zoomTitle');
  const subEl = document.getElementById('zoomSub');
  const imgEl = document.getElementById('zoomImg');
  const flipBtn = document.getElementById('zoomFlipBtn');
  const prevBtn = document.getElementById('zoomPrevBtn');
  const nextBtn = document.getElementById('zoomNextBtn');
  titleEl.textContent = zoomState.title;
  subEl.textContent = zoomState.list.length > 1
    ? `${zoomState.sub ? `${zoomState.sub} • ` : ''}${zoomState.idx + 1}/${zoomState.list.length}${zoomState.showingBack ? ' (Back)' : ' (Front)'}`
    : `${zoomState.sub || ''}${zoomState.showingBack ? ' (Back)' : ''}`;
  imgEl.src = zoomState.showingBack && zoomState.back ? zoomState.back : zoomState.front;
  flipBtn.style.display = zoomState.back ? '' : 'none';
  const hasList = zoomState.list.length > 1;
  prevBtn.style.display = hasList ? '' : 'none';
  nextBtn.style.display = hasList ? '' : 'none';
}

window.openZoomModal = (title, front, back = '', opts = {}) => {
  zoomState = {
    title,
    sub: opts.sub || '',
    front,
    back: back || '',
    showingBack: Boolean(opts.showingBack),
    list: Array.isArray(opts.list) ? opts.list : [],
    idx: typeof opts.idx === 'number' ? opts.idx : -1,
  };
  syncZoomView();
  document.getElementById('zoomModal').classList.add('open');
};

function stepZoomList(delta) {
  if (!zoomState.list.length || zoomState.idx < 0) return;
  const n = zoomState.list.length;
  const nextIdx = (zoomState.idx + delta + n) % n;
  const c = zoomState.list[nextIdx];
  zoomState.idx = nextIdx;
  zoomState.title = c.name;
  zoomState.sub = c.deck || '';
  zoomState.front = c.front;
  zoomState.back = c.back || '';
  zoomState.showingBack = false;
  syncZoomView();
}

document.getElementById('zoomCloseBtn').addEventListener('click', () => {
  document.getElementById('zoomModal').classList.remove('open');
});
document.getElementById('zoomFlipBtn').addEventListener('click', () => {
  if (!zoomState.back) return;
  zoomState.showingBack = !zoomState.showingBack;
  syncZoomView();
});
document.getElementById('zoomPrevBtn').addEventListener('click', () => stepZoomList(-1));
document.getElementById('zoomNextBtn').addEventListener('click', () => stepZoomList(1));
document.getElementById('zoomModal').addEventListener('click', (e) => {
  if (e.target.id === 'zoomModal') e.currentTarget.classList.remove('open');
});

// ==================== RULEBOOK TEXT REFERENCE MODAL ====================
let rulesRefState = { tab: 'statuses', search: '' };

function renderRulesRefModal() {
  const controls = document.getElementById('rulesRefControls');
  const grid = document.getElementById('qrGrid');
  const q = rulesRefState.search.trim().toLowerCase();

  const entries = RULES_REF_ENTRIES.filter((e) => {
    if (!q && e.tab !== rulesRefState.tab) return false;
    if (q) {
      return `${e.name} ${e.kind} ${e.trigger} ${e.summary}`.toLowerCase().includes(q);
    }
    return true;
  });

  controls.innerHTML = `
    <div class="sub-tab-row" role="tablist" aria-label="Rule Categories">
      ${RULES_REF_TABS.map((t) => `
        <button class="sub-tab-btn ${!q && rulesRefState.tab === t.id ? 'active' : ''}" role="tab" data-rtab="${t.id}">${t.label}</button>
      `).join('')}
    </div>
    <div style="display:flex;align-items:center;gap:6px;">
      <input id="rulesRefSearchInp" type="text" value="${rulesRefState.search.replace(/"/g, '&quot;')}" placeholder="Search Poison, Burrow, Push, Re-Equip..." style="width:240px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:5px 9px;font-size:12px;" />
      ${q ? '<button class="small" id="rulesRefClearBtn">✕</button>' : ''}
    </div>
  `;

  controls.querySelectorAll('[data-rtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rulesRefState.tab = btn.dataset.rtab;
      rulesRefState.search = '';
      renderRulesRefModal();
    });
  });
  document.getElementById('rulesRefSearchInp')?.addEventListener('input', (e) => {
    rulesRefState.search = e.target.value;
    renderRulesRefModal();
    const el = document.getElementById('rulesRefSearchInp');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  });
  document.getElementById('rulesRefClearBtn')?.addEventListener('click', () => {
    rulesRefState.search = '';
    renderRulesRefModal();
  });

  grid.innerHTML = entries.length ? entries.map((e) => `
    <article class="rule-card">
      <div class="rule-card-head">
        <strong class="rule-card-title">${e.name}</strong>
        <span class="rule-kind-badge ${e.kindColor || 'amber'}">${e.kind}</span>
      </div>
      <div class="rule-trigger">${e.trigger}</div>
      <div class="rule-summary">${e.summary}</div>
    </article>
  `).join('') : `<div style="grid-column:1/-1;text-align:center;padding:30px;color:var(--muted);">No rule entries match "${rulesRefState.search}".</div>`;
}

document.getElementById('qrBtn').addEventListener('click', () => {
  renderRulesRefModal();
  document.getElementById('qrModal').classList.add('open');
});
document.getElementById('qrCloseBtn').addEventListener('click', () => {
  document.getElementById('qrModal').classList.remove('open');
});
document.getElementById('qrModal').addEventListener('click', (e) => {
  if (e.target.id === 'qrModal') e.currentTarget.classList.remove('open');
});

// ==================== COMPLETE CARD VAULT ====================
const VAULT_SECTIONS = [
  { label: 'Monster Cards', decks: ['Core Combatant', 'Hidden Large', 'Esper', 'Boss'] },
];

let cachedVaultCards = null;
function getAllVaultCards() {
  if (cachedVaultCards) return cachedVaultCards;
  cachedVaultCards = MONSTER_CATALOG.map((m) => ({
    id: `mon_${m.id}`,
    name: m.name,
    deck: m.category || 'Core Combatant',
    front: m.cardFront,
    back: m.cardBack,
    isHidden: Boolean(m.isHidden),
  }));
  return cachedVaultCards;
}

const vaultCountBadgeEl = document.getElementById('vaultCountBadge');
if (vaultCountBadgeEl) vaultCountBadgeEl.textContent = String(getAllVaultCards().length);

let vaultFilterState = { deck: 'Core Combatant', search: '', pageLimit: 72, flipped: new Set(), globalBack: false };

function renderVaultModalContents(preserveScroll = false) {
  const sidebar = document.getElementById('vaultSidebar');
  const controls = document.getElementById('vaultControls');
  const grid = document.getElementById('vaultGrid');
  const prevScroll = preserveScroll ? grid.scrollTop : 0;

  const allCards = getAllVaultCards();
  const deckCounts = {};
  for (const c of allCards) deckCounts[c.deck] = (deckCounts[c.deck] || 0) + 1;

  const q = vaultFilterState.search.trim().toLowerCase();
  const filtered = allCards.filter((c) => {
    if (vaultFilterState.deck !== 'All' && c.deck !== vaultFilterState.deck) return false;
    if (q) return c.name.toLowerCase().includes(q) || c.deck.toLowerCase().includes(q);
    return true;
  });

  document.getElementById('vaultSub').textContent = `${vaultFilterState.deck === 'All' ? 'All Decks' : vaultFilterState.deck} • Showing ${Math.min(filtered.length, vaultFilterState.pageLimit)} of ${filtered.length} (${allCards.length} total cards)`;

  // Left deck navigation menu
  const knownDecks = new Set(VAULT_SECTIONS.flatMap((s) => s.decks));
  const extraDecks = Object.keys(deckCounts).filter((d) => !knownDecks.has(d)).sort();
  const sections = extraDecks.length ? [...VAULT_SECTIONS, { label: 'Other', decks: extraDecks }] : VAULT_SECTIONS;

  sidebar.innerHTML = `
    <button class="vault-deck-btn ${vaultFilterState.deck === 'All' ? 'active' : ''}" data-vdeck="All">
      <span>★ All Cards</span>
      <span class="vault-deck-count">${allCards.length}</span>
    </button>
    ${sections.map((sec) => {
      const validDecks = sec.decks.filter((d) => deckCounts[d]);
      if (!validDecks.length) return '';
      return `<div class="vault-sec-label">${sec.label}</div>` + validDecks.map((d) => `
        <button class="vault-deck-btn ${vaultFilterState.deck === d ? 'active' : ''}" data-vdeck="${d}">
          <span>${d}</span>
          <span class="vault-deck-count">${deckCounts[d]}</span>
        </button>
      `).join('');
    }).join('')}
  `;
  sidebar.querySelectorAll('[data-vdeck]').forEach((btn) => {
    btn.addEventListener('click', () => {
      vaultFilterState.deck = btn.dataset.vdeck;
      vaultFilterState.pageLimit = 72;
      renderVaultModalContents(false);
    });
  });

  // Top search toolbar
  controls.innerHTML = `
    <input id="vaultSearchInp" class="vault-search-inp" type="text" value="${vaultFilterState.search.replace(/"/g, '&quot;')}" placeholder="Search all ${allCards.length} cards by name or deck..." />
    <span class="badge" style="color:var(--accent);border-color:rgba(240,180,76,0.4);">${filtered.length} match${filtered.length === 1 ? '' : 'es'}</span>
    ${q ? '<button class="small" id="vaultClearSearchBtn">✕ Clear</button>' : ''}
  `;
  const searchEl = document.getElementById('vaultSearchInp');
  searchEl.addEventListener('input', (e) => {
    vaultFilterState.search = e.target.value;
    vaultFilterState.pageLimit = 72;
    renderVaultModalContents(false);
    const el = document.getElementById('vaultSearchInp');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  });
  document.getElementById('vaultClearSearchBtn')?.addEventListener('click', () => {
    vaultFilterState.search = '';
    renderVaultModalContents(false);
  });

  const shown = filtered.slice(0, vaultFilterState.pageLimit);
  grid.innerHTML = shown.length ? shown.map((c) => {
    const isFlipped = vaultFilterState.flipped.has(c.id);
    const showBack = vaultFilterState.globalBack ? !isFlipped : isFlipped;
    const imgSrc = showBack && c.back ? c.back : c.front;
    const thumbCls = c.deck === 'Disciplines' ? 'is-disc' : ['Combatants', 'Espers', 'Exalted Espers', 'Hidden Large', 'Abraxis', 'Promo Large'].includes(c.deck) ? 'is-wide' : '';
    return `
      <div class="vault-card">
        <div class="vault-card-thumb ${thumbCls}" data-vzoom="${c.id}">
          <img src="${imgSrc}" loading="lazy" alt="${c.name.replace(/"/g, '&quot;')}" />
        </div>
        <div class="vault-card-title" title="${c.name.replace(/"/g, '&quot;')}">${c.name}</div>
        <div class="vault-card-foot">
          <span class="vault-deck-tag">${c.deck}</span>
          ${c.back ? `<button class="small" data-vflip="${c.id}" title="Flip Front / Back">↻ Flip</button>` : ''}
        </div>
      </div>`;
  }).join('') + (filtered.length > vaultFilterState.pageLimit ? `<button class="primary" id="vaultLoadMore" style="grid-column:1/-1;padding:10px;">Load More (${filtered.length - vaultFilterState.pageLimit} remaining)</button>` : '')
    : `<div style="grid-column:1/-1;text-align:center;padding:40px;color:var(--muted);">No cards match "${vaultFilterState.search}".</div>`;

  if (preserveScroll) grid.scrollTop = prevScroll;

  grid.querySelectorAll('[data-vzoom]').forEach((box) => {
    box.addEventListener('click', () => {
      const idx = filtered.findIndex((x) => x.id === box.dataset.vzoom);
      const card = filtered[idx];
      if (!card) return;
      const isFlipped = vaultFilterState.flipped.has(card.id);
      const showBack = vaultFilterState.globalBack ? !isFlipped : isFlipped;
      window.openZoomModal(card.name, card.front, card.back || '', {
        showingBack: showBack,
        sub: card.deck,
        list: filtered,
        idx,
      });
    });
  });
  grid.querySelectorAll('[data-vflip]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.vflip;
      if (vaultFilterState.flipped.has(id)) vaultFilterState.flipped.delete(id);
      else vaultFilterState.flipped.add(id);
      renderVaultModalContents(true);
    });
  });
  document.getElementById('vaultLoadMore')?.addEventListener('click', () => {
    vaultFilterState.pageLimit += 72;
    renderVaultModalContents(true);
  });
}

function openVaultModal() {
  renderVaultModalContents(false);
  document.getElementById('vaultModal').classList.add('open');
}

document.getElementById('openVaultBtn').addEventListener('click', openVaultModal);
document.getElementById('vaultFlipAllBtn').addEventListener('click', () => {
  vaultFilterState.globalBack = !vaultFilterState.globalBack;
  vaultFilterState.flipped.clear();
  renderVaultModalContents(true);
});
document.getElementById('vaultCloseBtn').addEventListener('click', () => {
  document.getElementById('vaultModal').classList.remove('open');
});
document.getElementById('vaultModal').addEventListener('click', (e) => {
  if (e.target.id === 'vaultModal') e.currentTarget.classList.remove('open');
});

// ==================== SAVE / LOAD / JSON MODAL ====================
function openSaveModal() {
  const modal = document.getElementById('saveModal');
  const body = document.getElementById('saveModalBody');
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SAVED_MAPS_KEY) || '{}'); } catch { saved = {}; }
  const names = Object.keys(saved);
  const exportPayload = JSON.stringify({ board: state.board, figures: state.figures }, null, 2);

  body.innerHTML = `
    <div style="display:flex;gap:8px;">
      <input id="saveMapNameInp" type="text" value="${(state.board.name || 'My Custom Map').replace(/"/g, '&quot;')}" placeholder="Custom map name..." style="flex:1;padding:6px 10px;border-radius:6px;border:1px solid var(--border);background:var(--bg);color:var(--text);" />
      <button class="primary" id="saveCurrentMapBtn">💾 Save Slot</button>
    </div>
    <div style="font-size:12px;font-weight:700;color:var(--accent);">Saved Slots (${names.length})</div>
    <div style="max-height:150px;overflow-y:auto;display:flex;flex-direction:column;gap:5px;">
      ${names.length ? names.map((n) => `
        <div style="display:flex;justify-content:space-between;align-items:center;background:var(--panel-2);padding:6px 10px;border-radius:6px;border:1px solid var(--border);">
          <span><strong>${n}</strong> <small style="color:var(--muted);">(${saved[n].board.cols}×${saved[n].board.rows}, ${saved[n].figures.length} figs)</small></span>
          <div style="display:flex;gap:5px;">
            <button class="small primary" data-loadslot="${n.replace(/"/g, '&quot;')}">Load</button>
            <button class="small danger" data-delslot="${n.replace(/"/g, '&quot;')}">Del</button>
          </div>
        </div>`).join('') : '<div style="color:var(--muted);font-size:12px;">No saved maps yet.</div>'}
    </div>
    <div style="font-size:12px;font-weight:700;color:var(--info);">Export / Import JSON</div>
    <textarea id="jsonExportArea" style="width:100%;height:140px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:8px;font-family:monospace;font-size:11px;">${exportPayload.replace(/</g, '&lt;')}</textarea>
    <div style="display:flex;gap:8px;justify-content:flex-end;">
      <button id="copyJsonBtn">📋 Copy JSON</button>
      <button class="primary" id="importJsonBtn">📥 Load from JSON</button>
    </div>
  `;

  document.getElementById('saveCurrentMapBtn').addEventListener('click', () => {
    const nm = document.getElementById('saveMapNameInp').value.trim() || 'Custom Map';
    state.board.name = nm;
    saved[nm] = { board: state.board, figures: state.figures };
    localStorage.setItem(SAVED_MAPS_KEY, JSON.stringify(saved));
    addLog(`💾 Saved map/setup "${nm}".`);
    openSaveModal();
  });
  body.querySelectorAll('[data-loadslot]').forEach((b) => {
    b.addEventListener('click', () => {
      const slot = saved[b.dataset.loadslot];
      if (slot) {
        state.board = normalizeBoard(JSON.parse(JSON.stringify(slot.board)));
        state.figures = JSON.parse(JSON.stringify(slot.figures));
        state.activePlan = null;
        addLog(`📂 Loaded saved setup "${b.dataset.loadslot}".`);
        saveState();
        modal.classList.remove('open');
        renderAll();
      }
    });
  });
  body.querySelectorAll('[data-delslot]').forEach((b) => {
    b.addEventListener('click', () => {
      delete saved[b.dataset.delslot];
      localStorage.setItem(SAVED_MAPS_KEY, JSON.stringify(saved));
      openSaveModal();
    });
  });
  document.getElementById('copyJsonBtn').addEventListener('click', () => {
    navigator.clipboard?.writeText(document.getElementById('jsonExportArea').value);
    addLog('📋 Copied map & encounter JSON to clipboard.');
  });
  document.getElementById('importJsonBtn').addEventListener('click', () => {
    try {
      const parsed = JSON.parse(document.getElementById('jsonExportArea').value);
      if (parsed.board && Array.isArray(parsed.figures)) {
        state.board = normalizeBoard(parsed.board);
        state.figures = parsed.figures;
        state.activePlan = null;
        addLog('📥 Imported map & encounter JSON.');
        saveState();
        modal.classList.remove('open');
        renderAll();
      }
    } catch (err) {
      alert(`Invalid JSON: ${err.message}`);
    }
  });
  modal.classList.add('open');
}
document.getElementById('openSaveModalBtn').addEventListener('click', openSaveModal);
document.getElementById('saveCloseBtn').addEventListener('click', () => {
  document.getElementById('saveModal').classList.remove('open');
});

// ==================== COMBATANT LOOT DECK MODAL (RULEBOOK p.20 & p.57) ====================
function clearCellTerrain(board, key) {
  for (const list of BOARD_TERRAIN_LISTS) {
    board[list] = (board[list] || []).filter((k) => k !== key);
  }
}

function getStampCells(col, row) {
  const b = state.board;
  const brush = state.mapBrush;
  if (brush === 'stamp_6x6' || brush === 'void_6x6' || brush === 'tile') {
    const anchorC = state.snap6x6 ? Math.floor(col / 6) * 6 : Math.min(col, Math.max(0, b.cols - 6));
    const anchorR = state.snap6x6 ? Math.floor(row / 6) * 6 : Math.min(row, Math.max(0, b.rows - 6));
    const cells = [];
    for (let dc = 0; dc < 6; dc++) {
      for (let dr = 0; dr < 6; dr++) {
        const cc = anchorC + dc;
        const rr = anchorR + dr;
        if (cc >= 0 && cc < b.cols && rr >= 0 && rr < b.rows) cells.push({ col: cc, row: rr });
      }
    }
    return cells;
  }
  const sz = state.brushSize || 1;
  const cells = [];
  for (let dc = 0; dc < sz; dc++) {
    for (let dr = 0; dr < sz; dr++) {
      const cc = col + dc;
      const rr = row + dr;
      if (cc >= 0 && cc < b.cols && rr >= 0 && rr < b.rows) cells.push({ col: cc, row: rr });
    }
  }
  return cells;
}

/** Stamp an original scanned tile (art + hand-tagged terrain & elevation) on a 6x6 block. */
function placeTileAt(col, row) {
  const sel = state.mapTile;
  const tile = sel ? TILE_BY_ID[sel.id] : null;
  if (!tile) { addLog('⚠️ Pick a tile from the Tile Library first.'); renderModeToolbar(); return; }
  const b = normalizeBoard(state.board);
  const ac = state.snap6x6 ? Math.floor(col / 6) * 6 : Math.min(col, Math.max(0, b.cols - 6));
  const ar = state.snap6x6 ? Math.floor(row / 6) * 6 : Math.min(row, Math.max(0, b.rows - 6));
  if (ac + 6 > 36 || ar + 6 > 36) { addLog('⚠️ Map is limited to 36×36 squares.'); return; }
  growBoardTo(Math.max(b.cols, ac + 6), Math.max(b.rows, ar + 6));
  b.tiles = b.tiles.filter((t) => Math.abs(t.col - ac) >= 6 || Math.abs(t.row - ar) >= 6);
  const rot = sel.rot || 0;
  const terr = rotateMatrix(tile.terrain, rot);
  const elev = rotateMatrix(tile.elevation, rot);
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 6; c++) {
      const key = `${ac + c},${ar + r}`;
      clearCellTerrain(b, key);
      const t = terr[r][c];
      if (t === 'void') {
        b.voidCells.push(key);
        delete b.elev[key];
        continue;
      }
      const list = TILE_TERRAIN_TO_LIST[t];
      if (list) b[list].push(key);
      const lvl = elev[r][c];
      if (lvl > 1) b.elev[key] = lvl; else delete b.elev[key];
    }
  }
  b.tiles.push({ id: tile.id, col: ac, row: ar, rot });
  addLog(`🗺 Placed tile ${tile.id} (rot ${rot}°) at (${ac},${ar}).`);
  saveState();
  renderAll();
}

/** Grow the board; new squares start as Void so L / Z shaped maps stay easy. */
function growBoardTo(cols, rows) {
  const b = normalizeBoard(state.board);
  const nc = Math.min(36, Math.max(b.cols, cols));
  const nr = Math.min(36, Math.max(b.rows, rows));
  if (nc === b.cols && nr === b.rows) return;
  for (let r = 0; r < nr; r++) {
    for (let c = 0; c < nc; c++) {
      if (c >= b.cols || r >= b.rows) b.voidCells.push(`${c},${r}`);
    }
  }
  b.cols = nc;
  b.rows = nr;
}

function paintTerrainAt(col, row) {
  const b = normalizeBoard(state.board);
  const brush = state.mapBrush;
  if (brush === 'tile') { placeTileAt(col, row); return; }
  const targetCells = getStampCells(col, row);
  const elevMatch = /^elev([1-4])$/.exec(brush);

  for (const { col: cc, row: rr } of targetCells) {
    const key = `${cc},${rr}`;
    if (elevMatch) {
      const lvl = Number(elevMatch[1]);
      if (lvl > 1) b.elev[key] = lvl; else delete b.elev[key];
      continue;
    }
    clearCellTerrain(b, key);
    if (brush === 'void' || brush === 'void_6x6') {
      b.voidCells.push(key);
      delete b.elev[key];
      b.tokens = (b.tokens || []).filter((t) => !(t.col === cc && t.row === rr));
      if (brush === 'void_6x6') b.tiles = b.tiles.filter((t) => !(cc >= t.col && cc < t.col + 6 && rr >= t.row && rr < t.row + 6));
    } else if (brush !== 'normal' && brush !== 'stamp_6x6') {
      if (!Array.isArray(b[brush])) b[brush] = [];
      if (!b[brush].includes(key)) b[brush].push(key);
    }
  }
  saveState();
  renderBoard();
}

function getTerrainAt(col, row) {
  const k = `${col},${row}`;
  const b = state.board;
  if ((b.voidCells || []).includes(k)) return 'void';
  if ((b.impassable || []).includes(k)) return 'impassable';
  if ((b.chasm || []).includes(k)) return 'chasm';
  if ((b.dangerous || []).includes(k)) return 'dangerous';
  if ((b.water || []).includes(k)) return 'water';
  if ((b.muck || []).includes(k)) return 'muck';
  if ((b.difficult || []).includes(k)) return 'difficult';
  if ((b.special || []).includes(k)) return 'special';
  if ((b.exit || []).includes(k)) return 'exit';
  if ((b.start || []).includes(k)) return 'start';
  return 'normal';
}

function isPlanInProgress(plan) {
  return Boolean(plan && Array.isArray(plan.steps) && plan.steps.some((s) => s.status !== 'pending'));
}

function moveFigureTo(fig, col, row) {
  if (!fig) return false;
  if (!canPlaceAnchor(col, row, fig.size, state.board, state.figures, fig.id, { burrowed: fig.burrowed })) {
    addLog(`⚠️ Cannot move ${fig.name} to (${col},${row}) — off-map, blocked, or occupied.`);
    renderInspector();
    return false;
  }
  fig.col = col;
  fig.row = row;
  addLog(`✋ Moved ${fig.name} to (${col},${row}).`);
  // Only preview-update if the active plan hasn't started yet AND it wasn't the activating monster itself being repositioned
  if (state.activePlan && !isPlanInProgress(state.activePlan) && state.activePlan.monsterId !== fig.id) {
    const activeMon = state.figures.find((f) => f.id === state.activePlan.monsterId);
    if (activeMon) state.activePlan = buildMonsterActivationPlan(activeMon, state.board, state.figures);
  }
  saveState();
  renderAll();
  return true;
}

function deployAtCell(kind, defId, col, row) {
  if (!kind || kind === 'move') return false;
  if (kind === 'token') {
    if (getTerrainAt(col, row) === 'void') {
      addLog(`⚠️ Cannot place token on off-map Void (${col},${row}).`);
      return false;
    }
    const existingIdx = (state.board.tokens || []).findIndex((t) => t.col === col && t.row === row && t.type === defId);
    if (existingIdx >= 0) {
      state.board.tokens.splice(existingIdx, 1);
      addLog(`🗑 Removed ${defId} token at (${col},${row}).`);
    } else {
      state.board.tokens.push({ id: nextUid('tok'), type: defId, col, row });
      addLog(`📍 Placed ${defId} token at (${col},${row}).`);
    }
    saveState();
    renderBoard();
    return true;
  }

  const size = kind === 'monster' ? (MONSTERS_BY_ID[defId]?.size || { w: 1, h: 1 }) : { w: 1, h: 1 };
  if (!canPlaceAnchor(col, row, size, state.board, state.figures, null, {})) {
    addLog(`⚠️ Cannot place at (${col},${row}) — off-map Void, blocked, or occupied.`);
    renderInspector();
    return false;
  }
  const fig = kind === 'monster'
    ? makeFigureFromMonster(defId, col, row)
    : makeFigureFromAdv(ADVENTURER_ROSTER.find((a) => a.id === defId), col, row);
  if (fig) {
    state.figures.push(fig);
    state.selectedFigureId = fig.id;
    addLog(`♟ Deployed ${fig.name} (${size.w}×${size.h}) at (${col},${row}).`);
    saveState();
    renderAll();
    return true;
  }
  return false;
}

function clearSimSelection() {
  if (!state.selectedFigureId && !state.activePlan && !state.relocateSelected) return;
  state.selectedFigureId = null;
  state.activePlan = null;
  state.hoverBoxPos = null;
  state.relocateSelected = false;
  saveState();
  renderAll();
}

function handleCellClick(col, row) {
  if (state.mode === 'map') {
    paintTerrainAt(col, row);
    return;
  }

  if (state.mode === 'deploy') {
    const sel = state.deploySelection;
    if (!sel || sel.kind === 'move') {
      const selected = state.figures.find((f) => f.id === state.selectedFigureId);
      if (selected) moveFigureTo(selected, col, row);
      return;
    }
    deployAtCell(sel.kind, sel.defId, col, row);
    return;
  }

  // Simulate mode: click valid square to move selected Adventurer (or Monster if Relocate armed);
  // clicking Void or clicking an empty cell while a Monster is selected (without Relocate) unselects!
  if (state.mode === 'sim') {
    const selected = state.figures.find((f) => f.id === state.selectedFigureId);
    if (!selected) return;
    if (getTerrainAt(col, row) === 'void') {
      clearSimSelection();
      return;
    }
    if (selected.team === 'adv' || state.relocateSelected) {
      state.relocateSelected = false;
      moveFigureTo(selected, col, row);
    } else {
      clearSimSelection();
    }
  }
}

function handleFigureClick(figId, e) {
  e.stopPropagation();
  if (Date.now() < suppressFigClickUntil) return;
  const fig = state.figures.find((f) => f.id === figId);
  if (!fig) return;

  // In Simulate mode, clicking the already-selected unit again unselects it to view the clean map
  if (state.mode === 'sim' && state.selectedFigureId === figId && !state.relocateSelected) {
    clearSimSelection();
    return;
  }

  state.selectedFigureId = figId;
  state.relocateSelected = false;

  if (state.mode === 'deploy') {
    const sel = state.deploySelection;
    // If a Token is armed, allow placing/toggling the token onto a figure's square cleanly!
    if (sel && sel.kind === 'token') {
      deployAtCell('token', sel.defId, fig.col, fig.row);
      return;
    }
    state.deploySelection = { kind: 'move', defId: null };
    state.activeTab = 'edit';
    addLog(`✋ Selected ${fig.name} (${fig.col},${fig.row}) — click any square or drag to move.`);
    renderAll();
    return;
  }

  if (fig.team === 'monster' && state.mode === 'sim') {
    state.activeInitKey = `mon:${fig.defId}`;
    // Keep existing calculated plan locked if this monster already has an active plan (especially after moving mid-turn!)
    if (!state.activePlan || state.activePlan.monsterId !== figId) {
      state.hoverBoxPos = null;
      state.activePlan = buildMonsterActivationPlan(fig, state.board, state.figures);
    }
    state.activeTab = 'ai';
    if (state.activePlan && state.activePlan.steps.length) {
      const s0 = state.activePlan.steps[state.activePlan.currentStepIdx] || state.activePlan.steps[0];
      addLog(`🤖 Active Plan ${fig.name} → Branch ${s0.branchIndex}: ${s0.summary}`);
    } else {
      addLog(`🤖 Selected ${fig.name} → No valid actions/targets.`);
    }
  } else {
    state.activeInitKey = fig.team === 'adv' ? `adv:${fig.id}` : `mon:${fig.defId}`;
    state.activeTab = 'ai';
    addLog(`🛡 Selected ${fig.name} (${fig.hp}/${fig.maxHp} HP) — inspect card slots on right or click square to move.`);
  }
  renderAll();
}

// ==================== STEP SOLVE & BREAK CHAIN ("HOVEL BOX") ====================
function applyStepEffects(step, monster, def) {
  if (step.movePlan && step.movePlan.to) {
    monster.col = step.movePlan.to.col;
    monster.row = step.movePlan.to.row;
    addLog(`👣 ${monster.name} moved to (${monster.col},${monster.row}).`);
    return;
  }
  if (step.displacePlans && step.displacePlans.length) {
    const movedMsgs = [];
    for (const dp of step.displacePlans) {
      const tgt = state.figures.find((f) => f.id === dp.targetId);
      if (!tgt || tgt.hp <= 0) continue;
      // Re-evaluate live displacement against current monster & obstacle positions
      const dirSign = dp.kind === 'push' ? +1 : -1;
      const liveDp = computeDisplacement(monster, tgt, dp.requestedSpaces || dp.spacesMoved || 2, dirSign, state.board, state.figures, false);
      const dest = liveDp?.to || dp.to;
      if (dest && canPlaceAnchor(dest.col, dest.row, tgt.size || { w: 1, h: 1 }, state.board, state.figures, tgt.id)) {
        const from = { col: tgt.col, row: tgt.row };
        tgt.col = dest.col;
        tgt.row = dest.row;
        movedMsgs.push(`${tgt.name} (${from.col},${from.row} → ${tgt.col},${tgt.row})`);
      }
    }
    const verb = step.displacePlans[0].kind === 'push' ? '💨 Pushed' : '🧲 Pulled';
    addLog(movedMsgs.length ? `${verb}: ${movedMsgs.join(' • ')}` : `${verb}: ${step.summary} (blocked / 0 spaces)`);
    return;
  }
  if (step.type === 'heal' && step.rawAction?.amount) {
    monster.hp = Math.min(monster.maxHp, monster.hp + step.rawAction.amount);
    addLog(`💚 ${monster.name} healed ${step.rawAction.amount} HP (${monster.hp}/${monster.maxHp}).`);
    return;
  }
  if (step.type === 'burrow') {
    monster.burrowed = true;
    addLog(`🕳 ${monster.name} Burrowed underground.`);
    return;
  }
  if (step.type === 'unburrow_crush') {
    monster.burrowed = false;
    addLog(`💥 ${monster.name} Un-Burrowed!`);
    return;
  }
  if (step.type === 'place_token_adjacent_all' && step.rawAction?.tokenType) {
    for (const c of getFootprintCells(monster)) {
      for (let dc = -1; dc <= 1; dc++) {
        for (let dr = -1; dr <= 1; dr++) {
          const nc = c.col + dc;
          const nr = c.row + dr;
          if (nc >= 0 && nc < state.board.cols && nr >= 0 && nr < state.board.rows) {
            if (!state.board.tokens.some((t) => t.col === nc && t.row === nr && t.type === step.rawAction.tokenType)) {
              state.board.tokens.push({ id: nextUid('tok'), type: step.rawAction.tokenType, col: nc, row: nr });
            }
          }
        }
      }
    }
    addLog(`💧 Placed ${step.rawAction.tokenType} tokens around ${monster.name}.`);
    return;
  }
  if (step.type === 'place_token_near_target' && step.targetPos && step.rawAction?.tokenType) {
    state.board.tokens.push({ id: nextUid('tok'), type: step.rawAction.tokenType, col: step.targetPos.col, row: step.targetPos.row });
    addLog(`🫧 Placed ${step.rawAction.tokenType} at (${step.targetPos.col},${step.targetPos.row}).`);
    return;
  }
  if (step.type === 'swap_with_token' && step.rawAction?.tokenType) {
    const tok = state.board.tokens.find((t) => t.type === step.rawAction.tokenType);
    if (tok) {
      const old = { col: monster.col, row: monster.row };
      monster.col = tok.col; monster.row = tok.row;
      tok.col = old.col; tok.row = old.row;
      addLog(`🌱 ${monster.name} swapped places with ${tok.type} to (${monster.col},${monster.row}).`);
    }
    return;
  }
  if (step.type === 'spawn_combatant') {
    const spawnId = step.rawAction?.spawnTypeId || 'cave_sickle_1';
    const cnt = step.rawAction?.count || 1;
    let placed = 0;
    for (let dc = -1; dc <= 2 && placed < cnt; dc++) {
      for (let dr = -1; dr <= 2 && placed < cnt; dr++) {
        const nc = monster.col + dc;
        const nr = monster.row + dr;
        if (canPlaceAnchor(nc, nr, { w: 1, h: 1 }, state.board, state.figures, null)) {
          const spawned = makeFigureFromMonster(spawnId, nc, nr);
          if (spawned) { state.figures.push(spawned); placed++; }
        }
      }
    }
    addLog(`🥚 ${monster.name} spawned ${placed}× Combatant adjacent.`);
    return;
  }
  addLog(`✅ Solved: ${monster.name} — ${step.summary}`);
}

function advancePlanPointer(plan) {
  let idx = plan.currentStepIdx;
  while (idx < plan.steps.length && plan.steps[idx].status !== 'pending') {
    idx++;
  }
  plan.currentStepIdx = idx;
  if (idx >= plan.steps.length && !state.activatedIds.includes(plan.monsterId)) {
    state.activatedIds.push(plan.monsterId);
  }
}

function ensureStepOutcome(step) {
  if (!step.outcome) {
    step.outcome = { atkMod: 0, dmgMod: 0, dodged: null, convCheck: null, applied: false, appliedDmg: 0 };
  }
  return step.outcome;
}

function computeStepOutcome(step, monster, tgt, board) {
  const out = step?.outcome || { atkMod: 0, dmgMod: 0, dodged: null, convCheck: null, applied: false, appliedDmg: 0 };
  const isSpell = Boolean(step?.type?.includes('spell'));
  const tgtKey = tgt ? `${tgt.col},${tgt.row}` : '';
  const inWater = Boolean(tgt && (board?.water || []).includes(tgtKey));
  const hasDarkness = Boolean(tgt && (tgt.effects || []).includes('Darkness'));
  const canDodge = Boolean(tgt && !isSpell && !inWater && !hasDarkness);
  const dodgeBlockReason = inWater ? '💧 In Water (Cannot Dodge)' : hasDarkness ? '🌑 Darkness (Cannot Dodge)' : '';

  if (isSpell) {
    const fm = /SPELL\s+(\d+)/i.exec(step.summary || '');
    const spellForce = fm ? Number(fm[1]) : 6;
    const conv = out.convCheck;
    const failed = conv ? !conv.passed : false;
    const dm = /deal\s+(\d+)\s+(?:PHYSICAL|MAGIC|IRREDUCIBLE)?\s*DMG/i.exec(step.summary || '');
    const baseDmg = dm ? Number(dm[1]) : 0;
    const isIrreducible = /IRREDUCIBLE/i.test(step.summary || '');
    const armorAbsorb = (!isIrreducible && tgt && failed && baseDmg > 0) ? (tgt.armor || 0) : 0;
    const finalDmg = failed && baseDmg > 0 ? Math.max(0, baseDmg + (out.dmgMod || 0) - armorAbsorb) : 0;
    return {
      isSpell: true,
      hasRoll: Boolean(conv),
      spellForce,
      convCheck: conv,
      hit: failed,
      dodged: false,
      canDodge: false,
      dodgeBlockReason: '',
      totalAtk: 0,
      effDef: tgt?.defense || 0,
      symBonus: 0,
      armorAbsorb,
      isIrreducible,
      finalDmg,
      applied: Boolean(out.applied),
    };
  }

  const roll = step?.rollResult || null;
  if (!roll) {
    return {
      isSpell: false,
      hasRoll: false,
      hit: false,
      dodged: Boolean(out.dodged?.success),
      canDodge,
      dodgeBlockReason,
      totalAtk: 0,
      effDef: tgt?.defense || 0,
      symBonus: 0,
      armorAbsorb: 0,
      isIrreducible: false,
      finalDmg: 0,
      applied: Boolean(out.applied),
    };
  }

  const totalAtk = roll.totalAtk + (out.atkMod || 0);
  const dodgeBonus = out.dodged ? out.dodged.bonus : 0;
  const effDef = (tgt?.defense || 0) + dodgeBonus;
  const rawHit = tgt ? totalAtk >= (tgt.defense || 0) : true;
  const dodged = Boolean(out.dodged && totalAtk < effDef);
  const hit = tgt ? (totalAtk >= effDef) : true;

  // Middara 1.2 Rulebook: Hit Difference (Roll - Defense) = +1 PHYSICAL DMG per point.
  // Physical DMG is reduced by Armor; Magic & Irreducible DMG ignore Armor.
  const hitDiff = (hit && tgt) ? Math.max(0, totalAtk - effDef) : 0;
  let symPhys = 0;
  let symMagic = 0;
  let symIrred = 0;
  for (const [sym, desc] of Object.entries(step.symbolAbilities || {})) {
    const count = sym === 'shield' ? roll.shields : sym === 'book' ? roll.books : sym === 'burst' ? roll.bursts : 0;
    if (count > 0) {
      const m = /\+(\d+)\s*(PHYSICAL|MAGIC|IRREDUCIBLE)?\s*DMG/i.exec(String(desc));
      if (m) {
        const val = Number(m[1]);
        const kind = (m[2] || 'PHYSICAL').toUpperCase();
        if (kind === 'MAGIC') symMagic += val;
        else if (kind === 'IRREDUCIBLE') symIrred += val;
        else symPhys += val;
      }
    }
  }
  const symBonus = symPhys + symMagic + symIrred;
  const isIrreducible = /IRREDUCIBLE/i.test(step.summary || '');
  const tgtArmor = (!isIrreducible && tgt && hit) ? (tgt.armor || 0) : 0;
  const physAfterArmor = Math.max(0, hitDiff + symPhys - tgtArmor);
  const armorAbsorb = hit ? Math.min(hitDiff + symPhys, tgtArmor) : 0;
  const finalDmg = hit ? Math.max(0, physAfterArmor + symMagic + symIrred + (out.dmgMod || 0)) : 0;

  return {
    isSpell: false,
    hasRoll: true,
    hit,
    rawHit,
    dodged,
    dodgeBonus,
    canDodge,
    dodgeBlockReason,
    totalAtk,
    effDef,
    hitDiff,
    symBonus,
    symPhys,
    symMagic,
    symIrred,
    armorAbsorb,
    isIrreducible,
    finalDmg,
    applied: Boolean(out.applied),
  };
}

function judgeUpcomingFUs(plan, curIdx, step, outcome) {
  const res = [];
  for (let i = curIdx + 1; i < plan.steps.length && plan.steps[i].isFU; i++) {
    const fu = plan.steps[i];
    if (fu.status !== 'pending') continue;
    let shouldBreak = false;
    let reason = 'Triggers';

    if (outcome.hasRoll) {
      if (outcome.dodged) {
        shouldBreak = true;
        reason = 'Dodged (cancels FU)';
      } else if (fu.isSymbolTrigger) {
        const bursts = step.rollResult?.bursts || 0;
        if (bursts <= 0) {
          shouldBreak = true;
          reason = 'No 💥 rolled';
        } else {
          reason = `💥 ×${bursts} rolled`;
        }
      } else if (!outcome.hit) {
        const needsHit = /\b(hit|hits|first hit|dealt damage|deal damage|if this attack hit)\b/i.test(`${fu.summary} ${fu.targetReason || ''}`);
        if (needsHit) {
          shouldBreak = true;
          reason = 'Missed (requires Hit)';
        } else {
          reason = 'Unconditional FU (no Dodge)';
        }
      } else {
        reason = 'Hit confirmed';
      }
    }
    res.push({ step: fu, shouldBreak, reason });
  }
  return res;
}

function applyStepDamageToTarget(step, tgt, outcome) {
  if (!tgt || !outcome || outcome.finalDmg <= 0) return 0;
  const out = ensureStepOutcome(step);
  if (out.applied) return 0;
  const before = tgt.hp;
  tgt.hp = Math.max(0, tgt.hp - outcome.finalDmg);
  out.applied = true;
  out.appliedDmg = before - tgt.hp;
  addLog(`💥 ${tgt.name} took ${outcome.finalDmg} DMG → HP ${tgt.hp}/${tgt.maxHp}${tgt.hp === 0 ? ' (DEFEATED!)' : ''}.`);
  return out.appliedDmg;
}

function solveCurrentStep() {
  const plan = state.activePlan;
  if (!plan || plan.currentStepIdx >= plan.steps.length) return;
  const curIdx = plan.currentStepIdx;
  const step = plan.steps[curIdx];
  const monster = state.figures.find((f) => f.id === plan.monsterId);
  if (!monster) return;

  pushUndoSnapshot();
  const tgt = step.targetId ? state.figures.find((f) => f.id === step.targetId) : null;
  const outcome = computeStepOutcome(step, monster, tgt, state.board);
  if (outcome.hasRoll && tgt && !step.outcome?.applied && outcome.finalDmg > 0) {
    applyStepDamageToTarget(step, tgt, outcome);
  }
  const fuJudges = judgeUpcomingFUs(plan, curIdx, step, outcome);
  for (const j of fuJudges) {
    if (j.shouldBreak) {
      j.step.status = 'broken';
      addLog(`⛔ Auto-Broke FU (${j.reason}): ${j.step.summary}`);
    }
  }
  applyStepEffects(step, monster, plan.def);
  step.status = 'solved';
  plan.currentStepIdx++;
  advancePlanPointer(plan);
  saveState();
  renderAll();
}

function breakCurrentChain(stopWholeTurn = false) {
  const plan = state.activePlan;
  if (!plan || plan.currentStepIdx >= plan.steps.length) return;
  pushUndoSnapshot();
  const cur = plan.steps[plan.currentStepIdx];

  if (stopWholeTurn) {
    for (let i = plan.currentStepIdx; i < plan.steps.length; i++) {
      if (plan.steps[i].status === 'pending') plan.steps[i].status = 'broken';
    }
    addLog(`⛔ Interrupted ${plan.def.name} — entire remaining activation broken!`);
  } else {
    // Break the current step AND any child FU / conditional steps chained from its chainGroupId.
    // Note: breaking an optional 💥 Symbol Trigger only cancels the symbol trigger itself, leaving hit-based conditional steps intact.
    const targetGroup = cur.chainGroupId;
    cur.status = 'broken';
    let brokenCount = 1;
    for (let i = plan.currentStepIdx + 1; i < plan.steps.length; i++) {
      const s = plan.steps[i];
      if (!cur.isSymbolTrigger && s.chainGroupId === targetGroup && (s.isFU || s.isConditionalThen)) {
        s.status = 'broken';
        brokenCount++;
      } else if (s.parentStepId === cur.id) {
        s.status = 'broken';
        brokenCount++;
      }
    }
    addLog(`⛔ Broke FU Chain on ${plan.def.name} (${brokenCount} linked step${brokenCount > 1 ? 's' : ''} cancelled).`);
  }

  plan.currentStepIdx++;
  advancePlanPointer(plan);
  saveState();
  renderAll();
}

function syncDicePoolFromActivePlan() {
  const plan = state.activePlan;
  if (!plan || plan.currentStepIdx >= plan.steps.length) return;
  const curStep = plan.steps[plan.currentStepIdx];
  const diceStep = curStep?.dicePool?.length
    ? curStep
    : plan.steps.slice(plan.currentStepIdx).find((s) => s.status === 'pending' && s.dicePool?.length);
  if (diceStep && diceStep.dicePool?.length) {
    state.dicePool = [...diceStep.dicePool];
    state.diceRollResult = diceStep.rollResult || null;
    state.dicePoolLabel = `${plan.def.name} • ${diceStep.kindLabel}`;
  }
}

function rollSharedDicePool() {
  if (!state.dicePool || !state.dicePool.length) {
    addLog('⚠️ Dice Pool is empty — add dice below the map first.');
    return;
  }
  const rolled = rollDicePool(state.dicePool);
  state.diceRollResult = rolled;

  const plan = state.activePlan;
  const curStep = plan && plan.currentStepIdx < plan.steps.length ? plan.steps[plan.currentStepIdx] : null;
  const isMonsterStepPool = Boolean(plan && state.dicePoolLabel?.startsWith(`${plan.def.name} •`));
  const tgt = isMonsterStepPool && curStep ? state.figures.find((f) => f.id === curStep.targetId) : null;
  const vsDef = tgt ? ` vs ${tgt.name} Def ${tgt.defense} → ${rolled.totalAtk >= tgt.defense ? 'HIT!' : 'MISS'}` : '';
  addLog(`🎲 Rolled ${state.dicePoolLabel}: ${rolled.totalAtk} ATK (🛡${rolled.shields} 📖${rolled.books} 💥${rolled.bursts}${rolled.skulls ? ` 💀${rolled.skulls}` : ''})${vsDef}`);
  saveState();
  renderDiceTray();
  renderHoverBox();
}

function rerollSharedDie(idx) {
  if (!state.diceRollResult || !state.diceRollResult.results[idx]) return;
  const old = state.diceRollResult.results[idx];
  const single = rollDicePool([old.dieKey]).results[0];
  const nextResults = state.diceRollResult.results.map((r, i) => (i === idx ? single : r));
  state.diceRollResult = recomputeRollSummary(nextResults);
  addLog(`🎲 Re-rolled ${DICE_DEFS[old.dieKey]?.name || old.dieKey} die → ${single.label} (Total ATK: ${state.diceRollResult.totalAtk})`);
  saveState();
  renderDiceTray();
  renderHoverBox();
}

function rollCurrentStepDice() {
  const plan = state.activePlan;
  if (!plan || plan.currentStepIdx >= plan.steps.length) return;
  const step = plan.steps[plan.currentStepIdx];
  if (!step.dicePool || !step.dicePool.length) return;
  state.dicePool = [...step.dicePool];
  state.dicePoolLabel = `${plan.def.name} • ${step.kindLabel}`;
  const rolled = rollDicePool(state.dicePool);
  step.rollResult = rolled;
  state.diceRollResult = rolled;
  const tgt = state.figures.find((f) => f.id === step.targetId);
  const vsDef = tgt ? ` vs ${tgt.name} Def ${tgt.defense} → ${rolled.totalAtk >= tgt.defense ? 'HIT!' : 'MISS'}` : '';
  addLog(`🎲 ${plan.def.name} rolled ${rolled.totalAtk} ATK (🛡${rolled.shields} 📖${rolled.books} 💥${rolled.bursts}${rolled.skulls ? ` 💀${rolled.skulls}` : ''})${vsDef}`);
  saveState();
  renderDiceTray();
  renderHoverBox();
}

// ==================== SHARED DICE POOL ====================
function renderDiceTray() {
  const bar = document.getElementById('diceTrayBar');
  if (!bar) return;
  const show = state.mode === 'sim';
  bar.style.display = show ? 'flex' : 'none';
  if (!show) return;

  const pool = state.dicePool || [];
  const roll = state.diceRollResult;
  const plan = state.activePlan;
  const curStep = plan && plan.currentStepIdx < plan.steps.length ? plan.steps[plan.currentStepIdx] : null;
  const stepWithDice = curStep?.dicePool?.length
    ? curStep
    : plan?.steps?.slice(plan.currentStepIdx || 0).find((s) => s.status === 'pending' && s.dicePool?.length);
  const tgt = state.dicePoolLabel?.startsWith(`${plan?.def?.name} •`) && curStep?.targetId
    ? state.figures.find((f) => f.id === curStep.targetId)
    : null;
  const vsHtml = roll && tgt
    ? `<span class="badge" style="border-color:${roll.totalAtk >= tgt.defense ? 'var(--ok)' : 'var(--danger)'};color:${roll.totalAtk >= tgt.defense ? '#8ff5c0' : '#ffb4b4'};">vs ${tgt.name} Def ${tgt.defense} → <b>${roll.totalAtk >= tgt.defense ? 'HIT!' : 'MISS'}</b></span>`
    : '';

  bar.innerHTML = `
    <div class="dice-tray-top">
      <div class="dice-sidebar-head">
        <strong style="font-size:12px;color:var(--accent);">🎲 Dice Pool</strong>
        <button class="small panel-hide-btn" id="collapseDiceBtn" title="Hide Dice Pool" style="padding:2px 6px;font-size:11px;">✕</button>
      </div>
      <div class="badge" style="font-size:10px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${state.dicePoolLabel || 'Manual Pool'}">${state.dicePoolLabel || 'Manual Pool'}</div>
      <div class="dice-pool-active" title="Click any die in the pool to remove it">
        ${pool.length ? pool.map((k, idx) => {
          const def = DICE_DEFS[k] || DICE_DEFS.white;
          return `<button class="pool-die-btn" data-poolrem="${idx}" style="background:${def.color};color:${def.textColor};" title="Remove ${def.name} die">${DIE_SHORT_CODE[k] || k[0].toUpperCase()}</button>`;
        }).join('') : '<span style="font-size:10px;color:var(--muted);">Empty — click +Dice</span>'}
      </div>
      <div class="dice-add-row">
        ${DIE_ORDER.map((k) => {
          const def = DICE_DEFS[k];
          return `<button class="dice-add-chip" data-pooladd="${k}" style="background:${def.color};color:${def.textColor};" title="Add ${def.name} die">+${DIE_SHORT_CODE[k]}</button>`;
        }).join('')}
      </div>
      <div class="dice-actions-row">
        ${stepWithDice ? `<button class="small" id="loadStepDiceBtn" title="Reload dice from ${plan.def.name} (${stepWithDice.kindLabel})">↻ Step</button>` : ''}
        <button class="small" id="clearDicePoolBtn" title="Clear dice pool">✕ Clear</button>
        <button class="small primary" id="rollPoolBtn">🎲 Roll Pool</button>
      </div>
    </div>
    ${roll ? `
      <div class="dice-results-strip">
        <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;font-size:11px;">
          <span class="badge" style="color:var(--accent);border-color:var(--accent);">ATK <b>${roll.totalAtk}</b></span>
          <span class="badge">🛡 <b>${roll.shields}</b></span>
          <span class="badge">📖 <b>${roll.books}</b></span>
          <span class="badge">💥 <b>${roll.bursts}</b></span>
          ${roll.skulls ? `<span class="badge" style="color:var(--danger);border-color:var(--danger);">💀 <b>${roll.skulls}</b></span>` : ''}
          ${vsHtml}
        </div>
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
          ${roll.results.map((r, i) => `
            <button class="rolled-face-btn" data-rerollidx="${i}" title="Click to re-roll ${DICE_DEFS[r.dieKey]?.name || r.dieKey} (${r.label})">
              <img src="${r.faceImg}" class="die-face-img" style="width:32px;height:32px;" alt="${r.dieKey} ${r.label}" />
            </button>`).join('')}
        </div>
      </div>` : ''}
  `;

  bar.querySelectorAll('[data-poolrem]').forEach((b) => {
    b.addEventListener('click', () => {
      const idx = Number(b.dataset.poolrem);
      state.dicePool.splice(idx, 1);
      state.diceRollResult = null;
      state.dicePoolLabel = 'Manual Dice Pool';
      saveState();
      renderDiceTray();
    });
  });
  bar.querySelectorAll('[data-pooladd]').forEach((b) => {
    b.addEventListener('click', () => {
      state.dicePool.push(b.dataset.pooladd);
      state.diceRollResult = null;
      state.dicePoolLabel = 'Manual Dice Pool';
      saveState();
      renderDiceTray();
    });
  });
  document.getElementById('loadStepDiceBtn')?.addEventListener('click', () => {
    if (!stepWithDice) return;
    state.dicePool = [...stepWithDice.dicePool];
    state.diceRollResult = stepWithDice.rollResult || null;
    state.dicePoolLabel = `${plan.def.name} • ${stepWithDice.kindLabel}`;
    saveState();
    renderDiceTray();
  });
  document.getElementById('clearDicePoolBtn')?.addEventListener('click', () => {
    state.dicePool = [];
    state.diceRollResult = null;
    state.dicePoolLabel = 'Manual Pool';
    saveState();
    renderDiceTray();
  });
  document.getElementById('rollPoolBtn')?.addEventListener('click', rollSharedDicePool);
  document.getElementById('collapseDiceBtn')?.addEventListener('click', () => {
    document.querySelector('.workspace')?.classList.add('hide-dice');
    syncPanelToggleBtns();
  });
  bar.querySelectorAll('[data-rerollidx]').forEach((b) => {
    b.addEventListener('click', () => rerollSharedDie(Number(b.dataset.rerollidx)));
  });
}

// ==================== RENDERING ====================
function tileChipsHtml(list) {
  const sel = state.mapTile;
  return list.map((t) => `<button class="tile-chip ${sel?.id === t.id ? 'active' : ''}" data-tilepick="${t.id}" title="${t.id}${t.note ? ' — ' + t.note : ''}"><img src="${t.thumb}" loading="lazy" decoding="async" alt="${t.id}" draggable="false" /><span>${t.id}</span></button>`).join('')
    || '<span style="color:var(--muted);font-size:11px;">No match</span>';
}

function filteredTiles() {
  const q = (state.tileSearch || '').trim().toLowerCase().replace(/^um/, '');
  return TILE_LIBRARY.filter((t) => !q || String(t.n).includes(q));
}

function renderTileLibraryHtml() {
  if (!state.tilePanelOpen) return '';
  const sel = state.mapTile;
  const list = filteredTiles();
  const rot = sel?.rot || 0;
  return `
    <div class="tile-lib">
      <div class="tile-lib-head">
        <strong style="color:var(--accent);">🗺 Tile Library</strong>
        <span style="color:var(--muted);font-size:11px;">${TILE_LIBRARY.length} original tiles · terrain &amp; elevation pre-tagged</span>
        <input id="tileSearchInp" type="text" placeholder="Search UM number…" value="${(state.tileSearch || '').replace(/"/g, '&quot;')}" />
        <button class="small" id="tileRotLBtn" title="Rotate counter-clockwise (R: clockwise)">⟲</button>
        <button class="small" id="tileRotRBtn" title="Rotate clockwise (R)">⟳</button>
        <button class="small" id="tileCloseBtn">Hide ▲</button>
      </div>
      <div class="tile-lib-body">
        <div class="tile-lib-preview">
          ${sel && TILE_BY_ID[sel.id]
            ? `<div class="tile-prev-frame"><img src="${TILE_BY_ID[sel.id].img}" style="transform:rotate(${rot}deg);" alt="${sel.id}" /></div>
               <div class="tile-prev-info"><b>${sel.id}</b> · ${rot}°<br/><span>Click a 6×6 block on the map to place</span></div>`
            : '<div class="tile-prev-info"><span>Select a tile below, rotate with ⟲ ⟳ (or key R), then click the map.</span></div>'}
        </div>
        <div class="tile-lib-grid">
          ${tileChipsHtml(list)}
        </div>
      </div>
    </div>`;
}

function rotateSelectedTile(delta) {
  if (!state.mapTile) return;
  state.mapTile.rot = ((((state.mapTile.rot || 0) + delta) % 360) + 360) % 360;
  saveState();
  renderModeToolbar();
}

function bindTileLibraryEvents(bar) {
  const bindPicks = () => bar.querySelectorAll('[data-tilepick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mapTile = { id: btn.dataset.tilepick, rot: state.mapTile?.rot || 0 };
      state.mapBrush = 'tile';
      saveState();
      renderModeToolbar();
    });
  });
  bindPicks();
  document.getElementById('tileRotLBtn')?.addEventListener('click', () => rotateSelectedTile(-90));
  document.getElementById('tileRotRBtn')?.addEventListener('click', () => rotateSelectedTile(90));
  document.getElementById('tileCloseBtn')?.addEventListener('click', () => { state.tilePanelOpen = false; saveState(); renderModeToolbar(); });
  document.getElementById('tileSearchInp')?.addEventListener('input', (e) => {
    state.tileSearch = e.target.value;
    const grid = bar.querySelector('.tile-lib-grid');
    if (grid) { grid.innerHTML = tileChipsHtml(filteredTiles()); bindPicks(); } // keep the input element (and focus) intact
  });
}

function renderModeToolbar() {
  requestAnimationFrame(() => fitSimBoard()); // toolbar height changes the stage size
  const bar = document.getElementById('modeToolbar');
  document.querySelectorAll('#modeTabs .mode-tab').forEach((btn) => {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if (state.mode === 'map') {
    bar.style.display = '';
    const b = state.board;
    bar.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;">
        <span style="font-size:11px;color:var(--muted);font-weight:700;">Grid:</span>
        <input id="gridColsInp" type="number" min="6" max="36" value="${b.cols}" style="width:48px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:3px 6px;font-size:11px;" />
        <span style="color:var(--muted);">×</span>
        <input id="gridRowsInp" type="number" min="6" max="36" value="${b.rows}" style="width:48px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:3px 6px;font-size:11px;" />
        <button class="small primary" id="applyGridSizeBtn">Apply</button>
        <button class="small" id="growColsBtn" title="Add 6 empty (Void) columns on the right">+6 ▶</button>
        <button class="small" id="growRowsBtn" title="Add 6 empty (Void) rows at the bottom">+6 ▼</button>
      </div>
      <span class="menu-sep" aria-hidden="true"></span>
      <div style="display:flex;gap:4px;flex-wrap:wrap;flex:1 1 100%;order:5;">
        ${TERRAIN_BRUSHES.map((tb) => `<button class="brush-btn ${state.mapBrush === tb.id ? 'active' : ''}" data-brush="${tb.id}" title="${tb.desc}">${tb.icon} ${tb.label}</button>`).join('')}
      </div>
      <span class="menu-sep" aria-hidden="true"></span>
      <div style="display:flex;gap:4px;align-items:center;">
        <button class="small ${state.snap6x6 ? 'primary' : ''}" id="snap6x6Btn" title="Snap 6×6 tiles cleanly to 6-square boundaries">Snap 6×6: ${state.snap6x6 ? 'ON' : 'OFF'}</button>
        <button class="small ${state.brushSize === 1 ? 'primary' : ''}" id="brush1Btn">1×1</button>
        <button class="small ${state.brushSize === 2 ? 'primary' : ''}" id="brush2Btn">2×2</button>
        <button class="small danger" id="clearTerrainBtn">Clear Terrain &amp; Tiles</button>
      </div>
      ${renderTileLibraryHtml()}
    `;
    document.getElementById('applyGridSizeBtn').addEventListener('click', () => {
      const c = Math.max(6, Math.min(36, Number(document.getElementById('gridColsInp').value) || 12));
      const r = Math.max(6, Math.min(36, Number(document.getElementById('gridRowsInp').value) || 12));
      state.board.cols = c;
      state.board.rows = r;
      state.figures = state.figures.filter((f) => f.col < c && f.row < r);
      saveState();
      renderAll();
    });
    bar.querySelectorAll('[data-brush]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mapBrush = btn.dataset.brush;
        if (state.mapBrush === 'tile') state.tilePanelOpen = true;
        saveState();
        renderModeToolbar();
      });
    });
    bindTileLibraryEvents(bar);
    document.getElementById('growColsBtn').addEventListener('click', () => { growBoardTo(state.board.cols + 6, state.board.rows); saveState(); renderAll(); });
    document.getElementById('growRowsBtn').addEventListener('click', () => { growBoardTo(state.board.cols, state.board.rows + 6); saveState(); renderAll(); });
    document.getElementById('snap6x6Btn').addEventListener('click', () => { state.snap6x6 = !state.snap6x6; saveState(); renderModeToolbar(); });
    document.getElementById('brush1Btn').addEventListener('click', () => { state.brushSize = 1; renderModeToolbar(); });
    document.getElementById('brush2Btn').addEventListener('click', () => { state.brushSize = 2; renderModeToolbar(); });
    document.getElementById('clearTerrainBtn').addEventListener('click', () => {
      for (const k of ['impassable', 'difficult', 'water', 'dangerous', 'muck', 'special', 'chasm', 'start', 'exit']) state.board[k] = [];
      state.board.elev = {};
      state.board.tiles = [];
      saveState();
      renderBoard();
    });
    return;
  }

  if (state.mode === 'deploy') {
    bar.style.display = '';
    const coreCount = MONSTER_CATALOG.filter((m) => m.category === 'Core Combatant').length;
    const esperCount = MONSTER_CATALOG.filter((m) => m.category === 'Opposing Esper').length;
    const bossCount = MONSTER_CATALOG.filter((m) => m.category === 'Boss / Hidden Large').length;
    let items = [];
    const q = state.deploySearch.trim().toLowerCase();
    if (state.deployTab === 'core') {
      items = MONSTER_CATALOG.filter((m) => m.category === 'Core Combatant').map((m) => ({
        kind: 'monster', defId: m.id, name: m.name, sub: `${m.size.w}×${m.size.h} • HP ${m.stats.hp} • ${m.tier.split('•')[0].trim()}`, img: m.cardFront,
      }));
    } else if (state.deployTab === 'esper') {
      items = MONSTER_CATALOG.filter((m) => m.category === 'Opposing Esper').map((m) => ({
        kind: 'monster', defId: m.id, name: m.name, sub: `${m.size.w}×${m.size.h} • HP ${m.stats.hp} • Esper`, img: m.cardFront,
      }));
    } else if (state.deployTab === 'boss') {
      items = MONSTER_CATALOG.filter((m) => m.category === 'Boss / Hidden Large').map((m) => ({
        kind: 'monster', defId: m.id, name: m.name, sub: `${m.size.w}×${m.size.h} • HP ${m.stats.hp} • Def ${m.stats.defense}`, img: m.cardFront,
      }));
    } else if (state.deployTab === 'adv') {
      items = ADVENTURER_ROSTER.map((a) => ({
        kind: 'adv', defId: a.id, name: a.name, sub: `HP ${a.hp} • Def ${a.defense} • Mv ${a.movement || 6}`, img: a.thumb || a.cardFront,
      }));
    } else if (state.deployTab === 'token') {
      items = BOARD_TOKEN_DEFS.map((t) => ({ kind: 'token', defId: t.id, name: `${t.icon} ${t.label}`, sub: t.desc, img: null }));
    }

    if (q) items = items.filter((it) => it.name.toLowerCase().includes(q) || it.sub.toLowerCase().includes(q));

    const selectedLabel = !state.deploySelection || state.deploySelection.kind === 'move'
      ? '✋ Move / Drag Unit'
      : `➕ Place: ${items.find((x) => x.defId === state.deploySelection.defId)?.name || state.deploySelection.defId}`;

    bar.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;width:100%;flex-wrap:wrap;">
        <div class="sub-tab-row" role="tablist" aria-label="Deploy Categories">
          <button class="sub-tab-btn ${state.deployTab === 'core' ? 'active' : ''}" role="tab" aria-selected="${state.deployTab === 'core'}" data-dtab="core">Monsters (${coreCount})</button>
          <button class="sub-tab-btn ${state.deployTab === 'esper' ? 'active' : ''}" role="tab" aria-selected="${state.deployTab === 'esper'}" data-dtab="esper">Espers (${esperCount})</button>
          <button class="sub-tab-btn ${state.deployTab === 'boss' ? 'active' : ''}" role="tab" aria-selected="${state.deployTab === 'boss'}" data-dtab="boss">Bosses (${bossCount})</button>
          <button class="sub-tab-btn ${state.deployTab === 'adv' ? 'active' : ''}" role="tab" aria-selected="${state.deployTab === 'adv'}" data-dtab="adv">Adventurers (${ADVENTURER_ROSTER.length})</button>
          <button class="sub-tab-btn ${state.deployTab === 'token' ? 'active' : ''}" role="tab" aria-selected="${state.deployTab === 'token'}" data-dtab="token">Tokens (${BOARD_TOKEN_DEFS.length})</button>
        </div>
        <input id="deploySearchInp" type="text" value="${state.deploySearch.replace(/"/g, '&quot;')}" placeholder="Search unit..." style="width:150px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:4px 8px;font-size:11px;" />
        <span class="badge" style="border-color:${state.deploySelection?.kind && state.deploySelection.kind !== 'move' ? 'var(--accent)' : 'var(--info)'};color:${state.deploySelection?.kind && state.deploySelection.kind !== 'move' ? 'var(--accent)' : '#8be9fd'};">${selectedLabel}</span>
        <div style="display:flex;gap:5px;margin-left:auto;">
          <button class="small danger" id="clearMonstersBtn">Clear Monsters</button>
          <button class="small danger" id="clearAllFigsBtn">Clear All</button>
        </div>
      </div>
      <div class="deploy-grid">
        <div class="deploy-chip ${!state.deploySelection || state.deploySelection.kind === 'move' ? 'active' : ''}" data-dkind="move" data-did="move">
          <div class="deploy-chip-meta">
            <strong>✋ Move / Select Unit</strong>
            <span>Click or drag figures on board</span>
          </div>
        </div>
        ${items.map((it) => {
          const active = state.deploySelection?.kind === it.kind && state.deploySelection?.defId === it.defId;
          return `<div class="deploy-chip ${active ? 'active' : ''}" draggable="true" data-dkind="${it.kind}" data-did="${it.defId}" title="Click then click map, or Drag directly onto map">
            ${it.img ? `<img src="${it.img}" alt="${it.name.replace(/"/g, '&quot;')}" draggable="false" />` : ''}
            <div class="deploy-chip-meta">
              <strong>${it.name}</strong>
              <span>${it.sub}</span>
            </div>
          </div>`;
        }).join('')}
      </div>
    `;

    bar.querySelectorAll('[data-dtab]').forEach((b) => b.addEventListener('click', () => { state.deployTab = b.dataset.dtab; renderModeToolbar(); }));
    document.getElementById('deploySearchInp').addEventListener('input', (e) => {
      state.deploySearch = e.target.value;
      renderModeToolbar();
      const el = document.getElementById('deploySearchInp');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
    document.getElementById('clearMonstersBtn').addEventListener('click', () => {
      state.figures = state.figures.filter((f) => f.team !== 'monster');
      state.activePlan = null;
      saveState();
      renderAll();
    });
    document.getElementById('clearAllFigsBtn').addEventListener('click', () => {
      state.figures = [];
      state.board.tokens = [];
      state.activePlan = null;
      saveState();
      renderAll();
    });
    bar.querySelectorAll('.deploy-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.deploySelection = { kind: chip.dataset.dkind, defId: chip.dataset.did };
        renderModeToolbar();
      });
      if (chip.dataset.dkind !== 'move') {
        chip.addEventListener('dragstart', (e) => {
          state.deploySelection = { kind: chip.dataset.dkind, defId: chip.dataset.did };
          e.dataTransfer.effectAllowed = 'copy';
          e.dataTransfer.setData('text/plain', JSON.stringify({ kind: chip.dataset.dkind, defId: chip.dataset.did }));
        });
      }
    });
    return;
  }

  if (state.mode === 'party') {
    bar.style.display = '';
    const advs = state.figures.filter((f) => f.team === 'adv');
    bar.innerHTML = `
      <span style="font-weight:700;color:var(--accent);">🎒 Adventurer Card Holder &amp; Shop</span>
      <span class="badge">${advs.length} Adventurers on Board</span>
      <span style="color:var(--muted);font-size:11px;">Equipped Limits: 2H Weapons (+1 Upg/H) · 1 Armor (+1 Upg) · 1 Acc · 1 Core (+1 Upg) · 3 Relics · 3 Cons · 1 Fam · 1 Comp · Pack 3 · Unlimited Disciplines</span>
    `;
    return;
  }

  // Simulate mode hides redundant secondary bar; 🔄 Re-Evaluate AI is in top bar
  bar.style.display = 'none';
  bar.innerHTML = '';
}

function setMapZoom(nextZoom) {
  const clamped = Math.max(0.5, Math.min(3.0, Math.round(nextZoom * 100) / 100));
  state.mapZoom = clamped;
  fitSimBoard();
}

function fitSimBoard() {
  const stage = document.getElementById('simStageScroll') || document.getElementById('simStage');
  const boardEl = document.getElementById('simBoard');
  if (!stage || !boardEl) return;
  const maxW = Math.max(220, stage.clientWidth - 20);
  const maxH = Math.max(200, stage.clientHeight - 20);
  const ratio = state.board.cols / state.board.rows;
  let w = maxW;
  let h = w / ratio;
  if (h > maxH) {
    h = maxH;
    w = h * ratio;
  }
  const zoom = state.mapZoom || 1;
  boardEl.style.width = `${Math.floor(w * zoom)}px`;
  boardEl.style.height = `${Math.floor(h * zoom)}px`;
  const lbl = document.getElementById('zoomResetBtn');
  if (lbl) lbl.textContent = `${Math.round(zoom * 100)}%`;
}

function renderBoard() {
  const b = state.board;
  const boardEl = document.getElementById('simBoard');
  const gridEl = document.getElementById('simGrid');
  const tokEl = document.getElementById('simTokensLayer');
  const ghostEl = document.getElementById('simGhostLayer');
  const svgEl = document.getElementById('simSvgLayer');
  const figEl = document.getElementById('simFiguresLayer');

  boardEl.classList.toggle('builder-active', state.mode === 'map');
  normalizeBoard(b);
  boardEl.classList.toggle('has-art', b.tiles.length > 0);
  const artEl = document.getElementById('simTileArt');
  if (artEl) {
    artEl.innerHTML = b.tiles.map((t) => {
      const def = TILE_BY_ID[t.id];
      if (!def) return '';
      return `<img class="tile-art-img" src="${def.img}" alt="${t.id}" draggable="false" decoding="async" style="left:${(t.col / b.cols) * 100}%;top:${(t.row / b.rows) * 100}%;width:${(6 / b.cols) * 100}%;height:${(6 / b.rows) * 100}%;transform:rotate(${t.rot || 0}deg);" />`;
    }).join('');
  }
  fitSimBoard();
  gridEl.style.gridTemplateColumns = `repeat(${b.cols}, 1fr)`;
  gridEl.style.gridTemplateRows = `repeat(${b.rows}, 1fr)`;

  // Determine highlights from activePlan / selected monster or selected adventurer move range
  const plan = state.activePlan;
  const activeMonster = plan ? state.figures.find((f) => f.id === plan.monsterId) : state.figures.find((f) => f.id === state.selectedFigureId && f.team === 'monster');
  const selectedAdv = state.mode === 'sim'
    ? state.figures.find((f) => f.id === state.selectedFigureId && f.team === 'adv' && f.hp > 0)
    : null;
  const advMove = selectedAdv ? computeAdventurerMoveRange(selectedAdv, b, state.figures) : null;
  const advLos = selectedAdv ? computeAdventurerLineOfSight(selectedAdv, b, state.figures) : null;
  const monLos = (state.mode === 'sim' && activeMonster && activeMonster.hp > 0)
    ? computeMonsterLineOfSight(activeMonster, b, state.figures)
    : null;
  const monThreat = (state.mode === 'sim' && activeMonster && activeMonster.hp > 0)
    ? computeMonsterThreatRanges(activeMonster, b, state.figures)
    : null;
  const curStep = plan && plan.currentStepIdx < plan.steps.length ? plan.steps[plan.currentStepIdx] : null;
  const pathKeys = new Set();
  if (curStep?.movePlan?.path) curStep.movePlan.path.forEach((p) => pathKeys.add(`${p.col},${p.row}`));
  if (curStep?.displacePlans?.length) {
    curStep.displacePlans.forEach((dp) => dp.path?.forEach((p) => pathKeys.add(`${p.col},${p.row}`)));
  }
  const targetKeys = new Set();
  if (curStep?.targetPos) targetKeys.add(`${curStep.targetPos.col},${curStep.targetPos.row}`);
  if (curStep?.displacePlans?.length) {
    curStep.displacePlans.forEach((dp) => dp.to && targetKeys.add(`${dp.to.col},${dp.to.row}`));
  }

  const voidSet = new Set(b.voidCells || []);

  // Cells (including perimeter borders for non-rectangular L / Z shapes & 6x6 tile seams!)
  const terrainIcon = { impassable: '🪨', difficult: '🌿', water: '💧', dangerous: '⚠️', muck: '🟤', special: '⭐', chasm: '🕳', start: 'ST', exit: '🚪' };
  let cellsHtml = '';
  for (let r = 0; r < b.rows; r++) {
    for (let c = 0; c < b.cols; c++) {
      const terr = getTerrainAt(c, r);
      const isVoid = terr === 'void';
      const key = `${c},${r}`;
      const cls = ['t-cell', `terrain-${terr}`];
      const elvLvl = b.elev[key] || 1;
      if (elvLvl > 1) cls.push(`elev-${elvLvl}`);
      if (!isVoid) {
        if (r === 0 || voidSet.has(`${c},${r - 1}`)) cls.push('edge-t');
        if (r === b.rows - 1 || voidSet.has(`${c},${r + 1}`)) cls.push('edge-b');
        if (c === 0 || voidSet.has(`${c - 1},${r}`)) cls.push('edge-l');
        if (c === b.cols - 1 || voidSet.has(`${c + 1},${r}`)) cls.push('edge-r');
        if ((c + 1) % 6 === 0 && c + 1 < b.cols && !voidSet.has(`${c + 1},${r}`)) cls.push('tile-seam-r');
        if ((r + 1) % 6 === 0 && r + 1 < b.rows && !voidSet.has(`${c},${r + 1}`)) cls.push('tile-seam-b');
        if (monThreat?.moveCells?.has(key)) cls.push('hl-mon-move');
        else if (monThreat?.attackCells?.has(key)) cls.push('hl-mon-atk');
        if (advMove?.reachable?.has(key)) cls.push('hl-adv-move');
        if (pathKeys.has(key)) cls.push('hl-path');
        if (targetKeys.has(key)) cls.push('hl-target');
      }
      cellsHtml += `<div class="${cls.join(' ')}" data-col="${c}" data-row="${r}">
        ${!isVoid && terrainIcon[terr] ? `<span class="cell-badge">${terrainIcon[terr]}</span>` : ''}
        ${!isVoid && elvLvl > 1 ? `<span class="cell-elev e${elvLvl}">E${elvLvl}</span>` : ''}
      </div>`;
    }
  }
  gridEl.innerHTML = cellsHtml;

  const updateStampPreview = (col, row, show) => {
    gridEl.querySelectorAll('.stamp-preview, .stamp-preview-cut').forEach((el) => el.classList.remove('stamp-preview', 'stamp-preview-cut'));
    if (!show || state.mode !== 'map') return;
    if (state.mapBrush !== 'stamp_6x6' && state.mapBrush !== 'void_6x6' && state.mapBrush !== 'tile' && state.brushSize <= 1) return;
    const pCls = (state.mapBrush === 'void_6x6' || state.mapBrush === 'void') ? 'stamp-preview-cut' : 'stamp-preview';
    for (const sc of getStampCells(col, row)) {
      const targetEl = gridEl.querySelector(`.t-cell[data-col="${sc.col}"][data-row="${sc.row}"]`);
      targetEl?.classList.add(pCls);
    }
  };

  gridEl.querySelectorAll('.t-cell').forEach((cell) => {
    const col = Number(cell.dataset.col);
    const row = Number(cell.dataset.row);
    cell.addEventListener('mousedown', (e) => {
      if (e.button === 0 && state.mode === 'map' && state.mapBrush !== 'tile') isPaintingMap = true;
      handleCellClick(col, row);
    });
    cell.addEventListener('mouseenter', () => {
      const t = getTerrainAt(col, row);
      const stepInfo = advMove?.reachable?.get(`${col},${row}`);
      const moveNote = stepInfo ? ` • Move: ${stepInfo.cost}/${advMove.maxMove} Mv` : '';
      let losNote = '';
      const hvLvl = b.elev[`${col},${row}`] || 1;
      const elevNote = hvLvl > 1 ? ` • Elevation ${hvLvl}` : '';
      if (advLos && t !== 'void' && t !== 'impassable' && `${col},${row}` !== advLos.originKey) {
        const li = advLos.visible.get(`${col},${row}`);
        losNote = li ? ` • LoS ✓${li.penalty ? ' (-1 ATK via ally/Hindering)' : ''}` : ' • LoS ✗';
      }
      document.getElementById('cellHoverInfo').textContent = t === 'void'
        ? `Off-Map Void (${col},${row}) — Use "Add 6×6 Tile" or "Floor (1×1)" in Map Builder to add floor`
        : `Square (${col},${row}) • Terrain: ${t.toUpperCase()}${elevNote}${moveNote}${losNote}`;
      updateStampPreview(col, row, true);
      if (isPaintingMap && state.mode === 'map') paintTerrainAt(col, row);
    });
  });
  gridEl.addEventListener('mouseleave', () => updateStampPreview(0, 0, false));

  // Tokens (drag to move in Deploy/Sim, right-click to remove)
  tokEl.innerHTML = (b.tokens || []).map((t) => {
    const def = BOARD_TOKEN_DEFS.find((d) => d.id === t.type) || { icon: '●', color: '#888' };
    const left = ((t.col + 0.5) / b.cols) * 100;
    const top = ((t.row + 0.5) / b.rows) * 100;
    return `<div class="board-token-chip" data-tokid="${t.id}" style="left:${left}%;top:${top}%;background:${def.color};" title="${t.type} token (${t.col},${t.row}) — Drag to move • Right-click to remove">${def.icon}</div>`;
  }).join('');
  tokEl.querySelectorAll('.board-token-chip').forEach((el) => {
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || state.mode === 'map') return;
      e.stopPropagation();
      const tok = (state.board.tokens || []).find((t) => t.id === el.dataset.tokid);
      if (tok) startTokenDrag(tok, e);
    });
    el.addEventListener('click', (e) => { e.stopPropagation(); });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      state.board.tokens = state.board.tokens.filter((t) => t.id !== el.dataset.tokid);
      saveState();
      renderBoard();
    });
  });

  // Ghost Destinations + SVG Arrows for ALL upcoming Move & Target steps (current step vivid, future steps translucent!)
  ghostEl.innerHTML = '';
  let svgHtml = `
    <defs>
      <marker id="arrowGreen" markerWidth="6" markerHeight="6" refX="4.5" refY="3" orient="auto">
        <path d="M0,0 L6,3 L0,6 Z" fill="#45c486" />
      </marker>
      <marker id="arrowRed" markerWidth="6" markerHeight="6" refX="4.5" refY="3" orient="auto">
        <path d="M0,0 L6,3 L0,6 Z" fill="#ef4444" />
      </marker>
    </defs>`;

  if (plan && activeMonster) {
    const mSize = activeMonster.size || { w: 1, h: 1 };
    let simAnchor = { col: activeMonster.col, row: activeMonster.row };
    for (let i = plan.currentStepIdx; i < plan.steps.length; i++) {
      const s = plan.steps[i];
      if (s.status !== 'pending') continue;
      const isCur = i === plan.currentStepIdx;
      const op = isCur ? 1 : 0.45;
      if (s.movePlan) {
        const mp = s.movePlan;
        if (mp.to.col !== mp.from.col || mp.to.row !== mp.from.row) {
          const pts = (mp.path && mp.path.length > 1 ? mp.path : [mp.from, mp.to]).map((p) =>
            `${((p.col + mSize.w / 2) / b.cols) * 100},${((p.row + mSize.h / 2) / b.rows) * 100}`
          ).join(' ');
          svgHtml += `<polyline points="${pts}" fill="none" stroke="#45c486" stroke-opacity="${op}" stroke-width="${isCur ? 0.95 : 0.65}" stroke-dasharray="1.8,1.2" marker-end="url(#arrowGreen)" />`;
          const gL = (mp.to.col / b.cols) * 100;
          const gT = (mp.to.row / b.rows) * 100;
          const gW = (mSize.w / b.cols) * 100;
          const gH = (mSize.h / b.rows) * 100;
          ghostEl.innerHTML += `<div class="ghost-footprint" style="left:${gL}%;top:${gT}%;width:${gW}%;height:${gH}%;opacity:${op};">Step ${i + 1}: (${mp.to.col},${mp.to.row})</div>`;
        }
        simAnchor = { col: mp.to.col, row: mp.to.row };
      } else if (s.targetPos && !s.isFU) {
        const tgtFig = state.figures.find((f) => f.id === s.targetId);
        const tSize = tgtFig?.size || { w: 1, h: 1 };
        const x1 = ((simAnchor.col + mSize.w / 2) / b.cols) * 100;
        const y1 = ((simAnchor.row + mSize.h / 2) / b.rows) * 100;
        const x2 = ((s.targetPos.col + tSize.w / 2) / b.cols) * 100;
        const y2 = ((s.targetPos.row + tSize.h / 2) / b.rows) * 100;
        svgHtml += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#ef4444" stroke-opacity="${op}" stroke-width="${isCur ? 0.9 : 0.6}" stroke-dasharray="1.5,1" marker-end="url(#arrowRed)" />`;
      }
    }
  }
  // Line of Sight dashed outline helper (grey-white for Adventurer, red for Monster)
  const renderLosOutline = (losRes, strokeColor, clsName) => {
    if (!losRes) return '';
    const inLos = new Set([...losRes.visible.keys(), ...(losRes.originKeys || (losRes.originKey ? [losRes.originKey] : []))]);
    const floorAt = (c, r) => c >= 0 && c < b.cols && r >= 0 && r < b.rows && !voidSet.has(`${c},${r}`);
    const hEdges = new Map();
    const vEdges = new Map();
    const addEdge = (map, line, start) => {
      if (!map.has(line)) map.set(line, []);
      map.get(line).push(start);
    };
    for (const k of inLos) {
      const [c, r] = k.split(',').map(Number);
      if (floorAt(c, r - 1) && !inLos.has(`${c},${r - 1}`)) addEdge(hEdges, r, c);
      if (floorAt(c, r + 1) && !inLos.has(`${c},${r + 1}`)) addEdge(hEdges, r + 1, c);
      if (floorAt(c - 1, r) && !inLos.has(`${c - 1},${r}`)) addEdge(vEdges, c, r);
      if (floorAt(c + 1, r) && !inLos.has(`${c + 1},${r}`)) addEdge(vEdges, c + 1, r);
    }
    const px = (x) => ((x / b.cols) * 100).toFixed(3);
    const py = (y) => ((y / b.rows) * 100).toFixed(3);
    const mergeRuns = (starts) => {
      const sorted = [...new Set(starts)].sort((a, z) => a - z);
      const runs = [];
      for (const s of sorted) {
        const last = runs[runs.length - 1];
        if (last && last[1] === s) last[1] = s + 1;
        else runs.push([s, s + 1]);
      }
      return runs;
    };
    let d = '';
    for (const [y, xs] of hEdges) for (const [x0, x1] of mergeRuns(xs)) d += `M${px(x0)} ${py(y)}L${px(x1)} ${py(y)}`;
    for (const [x, ys] of vEdges) for (const [y0, y1] of mergeRuns(ys)) d += `M${px(x)} ${py(y0)}L${px(x)} ${py(y1)}`;
    if (!d) return '';
    return `<path d="${d}" fill="none" stroke="rgba(8,10,18,0.78)" stroke-width="6.8" stroke-dasharray="10 7" vector-effect="non-scaling-stroke" />`
      + `<path class="${clsName}" d="${d}" fill="none" stroke="${strokeColor}" stroke-width="3.6" stroke-dasharray="10 7" vector-effect="non-scaling-stroke" />`;
  };
  svgHtml += renderLosOutline(advLos, '#e6e9f0', 'los-frame');
  svgHtml += renderLosOutline(monLos, '#ef4444', 'los-frame-monster');
  svgEl.setAttribute('viewBox', '0 0 100 100');
  svgEl.setAttribute('preserveAspectRatio', 'none');
  svgEl.innerHTML = svgHtml;

  // Figures
  figEl.innerHTML = state.figures.map((f) => {
    const w = f.size?.w || 1;
    const h = f.size?.h || 1;
    const left = (f.col / b.cols) * 100;
    const top = (f.row / b.rows) * 100;
    const width = (w / b.cols) * 100;
    const height = (h / b.rows) * 100;
    const cls = ['fig-unit', f.team];
    const isDone = f.team === 'monster' && (state.activatedIds || []).includes(f.id);
    if (f.id === state.selectedFigureId) cls.push('selected');
    if (curStep?.targetId === f.id) cls.push('targeted');
    if (f.hp <= 0) cls.push('defeated');
    if (f.burrowed) cls.push('burrowed');
    if (isDone) cls.push('activated');
    const fxHtml = (f.effects || []).slice(0, 3).map((fx) => `<span class="fig-fx-dot">${fx.slice(0, 3)}</span>`).join('');
    const art = f.thumb || f.cardFront || '';
    return `<div class="${cls.join(' ')}" data-figid="${f.id}" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%;" title="${f.name} (${f.hp}/${f.maxHp} HP) at (${f.col},${f.row}) • Click or Drag to move">
      <div class="fig-card" style="${f.color ? `border-color:${f.color};` : ''}">
        ${art ? `<img class="fig-art" src="${art}" alt="" draggable="false" />` : ''}
        ${isDone ? '<div class="fig-done-badge" title="Activated this round">✓</div>' : ''}
        <div class="fig-fx-strip">${f.burrowed ? '<span class="fig-fx-dot">BUR</span>' : ''}${fxHtml}</div>
        <div class="fig-hp-badge" style="color:${f.hp <= f.maxHp * 0.4 ? '#ff8a8a' : '#7ef7b2'};">${f.hp}/${f.maxHp}</div>
      </div>
    </div>`;
  }).join('');

  figEl.querySelectorAll('.fig-unit').forEach((el) => {
    const figId = el.dataset.figid;
    el.addEventListener('click', (e) => handleFigureClick(figId, e));
    el.addEventListener('contextmenu', (e) => {
      if (state.mode === 'deploy') {
        e.preventDefault();
        state.figures = state.figures.filter((f) => f.id !== figId);
        if (state.selectedFigureId === figId) state.selectedFigureId = null;
        if (state.activePlan?.monsterId === figId) state.activePlan = null;
        saveState();
        renderAll();
      }
    });
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || state.mode === 'map') return;
      const fig = state.figures.find((f) => f.id === figId);
      if (!fig) return;
      startFigureDrag(fig, e);
    });
  });
}

let activeFigDrag = null;
function startFigureDrag(fig, e) {
  activeFigDrag = { kind: 'fig', figId: fig.id, startX: e.clientX, startY: e.clientY, started: false, dropCol: fig.col, dropRow: fig.row, valid: true };
}
function startTokenDrag(tok, e) {
  activeFigDrag = { kind: 'tok', tokId: tok.id, startX: e.clientX, startY: e.clientY, started: false, dropCol: tok.col, dropRow: tok.row, valid: true };
}

window.addEventListener('mousemove', (e) => {
  if (!activeFigDrag) return;
  const dist = Math.hypot(e.clientX - activeFigDrag.startX, e.clientY - activeFigDrag.startY);
  if (!activeFigDrag.started && dist < 5) return;
  activeFigDrag.started = true;

  const boardEl = document.getElementById('simBoard');
  const ghostEl = document.getElementById('simGhostLayer');
  if (!boardEl || !ghostEl) return;

  const isTok = activeFigDrag.kind === 'tok';
  const fig = isTok ? null : state.figures.find((f) => f.id === activeFigDrag.figId);
  const tok = isTok ? (state.board.tokens || []).find((t) => t.id === activeFigDrag.tokId) : null;
  if (!fig && !tok) return;

  const rect = boardEl.getBoundingClientRect();
  const w = fig ? (fig.size?.w || 1) : 1;
  const h = fig ? (fig.size?.h || 1) : 1;
  const rawCol = Math.floor(((e.clientX - rect.left) / rect.width) * state.board.cols - (w - 1) / 2);
  const rawRow = Math.floor(((e.clientY - rect.top) / rect.height) * state.board.rows - (h - 1) / 2);
  const dropCol = Math.max(0, Math.min(state.board.cols - w, rawCol));
  const dropRow = Math.max(0, Math.min(state.board.rows - h, rawRow));
  const valid = isTok
    ? getTerrainAt(dropCol, dropRow) !== 'void'
    : canPlaceAnchor(dropCol, dropRow, fig.size, state.board, state.figures, fig.id, { burrowed: fig.burrowed });

  activeFigDrag.dropCol = dropCol;
  activeFigDrag.dropRow = dropRow;
  activeFigDrag.valid = valid;

  let dg = document.getElementById('simDragGhost');
  if (!dg) {
    dg = document.createElement('div');
    dg.id = 'simDragGhost';
    ghostEl.appendChild(dg);
  }
  dg.className = `drag-ghost ${valid ? '' : 'invalid'}`;
  dg.style.left = `${(dropCol / state.board.cols) * 100}%`;
  dg.style.top = `${(dropRow / state.board.rows) * 100}%`;
  dg.style.width = `${(w / state.board.cols) * 100}%`;
  dg.style.height = `${(h / state.board.rows) * 100}%`;
  dg.textContent = valid ? `(${dropCol},${dropRow})` : 'Blocked';
});

window.addEventListener('mouseup', () => {
  if (!activeFigDrag) return;
  const drag = activeFigDrag;
  activeFigDrag = null;
  document.getElementById('simDragGhost')?.remove();
  if (drag.started) {
    suppressFigClickUntil = Date.now() + 120;
    if (drag.kind === 'tok') {
      const tok = (state.board.tokens || []).find((t) => t.id === drag.tokId);
      if (tok && drag.valid && (drag.dropCol !== tok.col || drag.dropRow !== tok.row)) {
        const from = `(${tok.col},${tok.row})`;
        tok.col = drag.dropCol;
        tok.row = drag.dropRow;
        addLog(`📌 Moved ${tok.type} token ${from} → (${tok.col},${tok.row}).`);
        saveState();
        renderAll();
      }
      return;
    }
    const fig = state.figures.find((f) => f.id === drag.figId);
    if (fig && drag.valid && (drag.dropCol !== fig.col || drag.dropRow !== fig.row)) {
      state.selectedFigureId = fig.id;
      moveFigureTo(fig, drag.dropCol, drag.dropRow);
    }
  }
});

function renderHoverBox() {
  const box = document.getElementById('simHoverBox');
  const body = document.getElementById('simHoverBody');
  const plan = state.activePlan;
  if (!plan || state.mode !== 'sim') {
    box.classList.remove('open');
    return;
  }

  const monster = state.figures.find((f) => f.id === plan.monsterId);
  if (!monster) {
    box.classList.remove('open');
    return;
  }

  box.classList.add('open');

  // Smart non-occluding placement inside .sim-stage (prefers Void quadrants & side margins; avoids monster/destinations/targets)
  if (!state.hoverBoxPos) {
    const stageEl = document.getElementById('simStage');
    const stageRect = stageEl.getBoundingClientRect();
    const boardRect = document.getElementById('simBoard').getBoundingClientRect();
    if (boardRect.width > 0 && stageRect.width > 0) {
      const boxW = Math.min(370, stageRect.width - 16);
      const boxH = Math.min(340, stageRect.height - 16);
      const bLeft = boardRect.left - stageRect.left;
      const bTop = boardRect.top - stageRect.top;
      const cellW = boardRect.width / state.board.cols;
      const cellH = boardRect.height / state.board.rows;

      // Collect protected rects (monster, upcoming move destinations, upcoming targets)
      const protectedRects = [
        {
          x: bLeft + monster.col * cellW,
          y: bTop + monster.row * cellH,
          w: (monster.size?.w || 1) * cellW,
          h: (monster.size?.h || 1) * cellH,
          weight: 5000,
        },
      ];
      for (const s of plan.steps) {
        if (s.movePlan?.to) {
          protectedRects.push({
            x: bLeft + s.movePlan.to.col * cellW,
            y: bTop + s.movePlan.to.row * cellH,
            w: (monster.size?.w || 1) * cellW,
            h: (monster.size?.h || 1) * cellH,
            weight: 3500,
          });
        }
        if (s.targetPos) {
          protectedRects.push({
            x: bLeft + s.targetPos.col * cellW,
            y: bTop + s.targetPos.row * cellH,
            w: cellW,
            h: cellH,
            weight: 2800,
          });
        }
      }

      const overlapArea = (a, b) => {
        const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
        const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
        return ix * iy;
      };

      const voidSet = new Set(state.board.voidCells || []);
      const maxX = Math.max(8, stageRect.width - boxW - 8);
      const maxY = Math.max(8, stageRect.height - boxH - 8);
      const candidates = [
        { x: maxX, y: 8 },
        { x: maxX, y: maxY },
        { x: 8, y: 8 },
        { x: 8, y: maxY },
        { x: Math.min(maxX, bLeft + boardRect.width + 10), y: 8 },
        { x: Math.min(maxX, bLeft + boardRect.width + 10), y: maxY },
        { x: Math.max(8, bLeft - boxW - 10), y: 8 },
        { x: Math.max(8, bLeft - boxW - 10), y: maxY },
        { x: Math.min(maxX, bLeft + boardRect.width * 0.5), y: 8 },
        { x: Math.min(maxX, bLeft + boardRect.width * 0.5), y: maxY },
      ];

      let best = candidates[0];
      let bestScore = -Infinity;
      for (const cand of candidates) {
        const cRect = { x: cand.x, y: cand.y, w: boxW, h: boxH };
        let score = 0;
        for (const pr of protectedRects) {
          if (overlapArea(cRect, pr) > 0) score -= pr.weight;
        }
        // Check overlap with Void vs Active floor cells
        for (let r = 0; r < state.board.rows; r++) {
          for (let c = 0; c < state.board.cols; c++) {
            const cellRect = { x: bLeft + c * cellW, y: bTop + r * cellH, w: cellW, h: cellH };
            const area = overlapArea(cRect, cellRect);
            if (area > cellW * cellH * 0.25) {
              score += voidSet.has(`${c},${r}`) ? 35 : -25;
            }
          }
        }
        // Prefer positions slightly outside the board altogether when stage has side margin
        const boardOverlap = overlapArea(cRect, { x: bLeft, y: bTop, w: boardRect.width, h: boardRect.height });
        if (boardOverlap === 0) score += 2000;
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      state.hoverBoxPos = { left: Math.round(best.x), top: Math.round(best.y) };
      box.style.left = `${state.hoverBoxPos.left}px`;
      box.style.top = `${state.hoverBoxPos.top}px`;
    }
  } else {
    box.style.left = `${state.hoverBoxPos.left}px`;
    box.style.top = `${state.hoverBoxPos.top}px`;
  }

  document.getElementById('hoverMonsterImg').src = monster.cardFront;
  document.getElementById('hoverMonsterImg').onclick = () => window.openZoomModal(monster.name, monster.cardFront, monster.cardBack);
  document.getElementById('hoverMonsterName').textContent = `${monster.name} (${monster.col},${monster.row})`;
  const passivesTxt = plan.def?.passives?.length ? ` • ${plan.def.passives.map((p) => p.name).join(', ')}` : '';
  const subEl = document.getElementById('hoverMonsterSub');
  if (subEl) subEl.textContent = `Def ${monster.defense} • Arm ${monster.armor} • Mv ${monster.movement}${passivesTxt}`;
  document.getElementById('hoverMonsterStats').innerHTML = `
    <span style="display:inline-flex;align-items:center;gap:3px;">
      HP <strong>${monster.hp}/${monster.maxHp}</strong>
      <button class="small" id="hHpM5" style="padding:0 4px;">-5</button>
      <button class="small" id="hHpM1" style="padding:0 4px;">-1</button>
      <button class="small" id="hHpP1" style="padding:0 4px;">+1</button>
      <button class="small" id="hRelocate" style="padding:0 5px;" title="Click a square or drag monster to move">✋</button>
    </span>`;
  const modHp = (d) => {
    monster.hp = Math.max(0, Math.min(monster.maxHp, monster.hp + d));
    if (!isPlanInProgress(state.activePlan)) {
      state.activePlan = buildMonsterActivationPlan(monster, state.board, state.figures);
    }
    saveState();
    renderAll();
  };
  document.getElementById('hHpM5').onclick = () => modHp(-5);
  document.getElementById('hHpM1').onclick = () => modHp(-1);
  document.getElementById('hHpP1').onclick = () => modHp(1);
  document.getElementById('hRelocate').onclick = () => {
    state.relocateSelected = !state.relocateSelected;
    addLog(state.relocateSelected ? `✋ Click any valid floor square on the map to move ${monster.name} (or just drag it).` : 'Cancelled click-move.');
  };

  const curIdx = plan.currentStepIdx;
  const curStep = curIdx < plan.steps.length ? plan.steps[curIdx] : null;
  const completed = !curStep;

  const pillsHtml = plan.steps.map((s, idx) => {
    const cls = ['chain-pill'];
    if (idx === curIdx && s.status === 'pending') cls.push('current');
    if (s.status === 'solved') cls.push('solved');
    if (s.status === 'broken') cls.push('broken');
    if (s.isFU) cls.push('fu');
    const icon = s.isFU ? '🔗FU' : s.movePlan ? '👣Move' : s.displacePlans?.length ? (s.displacePlans[0].kind === 'push' ? '💨Push' : '🧲Pull') : s.type.includes('spell') ? '✨Spell' : '⚔️Atk';
    return `<span class="${cls.join(' ')}" title="${s.summary}">${idx + 1}. ${icon}</span>`;
  }).join('');

  if (completed) {
    body.innerHTML = `
      <div class="chain-pills">${pillsHtml || '<span style="color:var(--muted);font-size:11px;">No valid branches triggered.</span>'}</div>
      <div class="active-step-card">
        <strong style="color:var(--success);">✔ Monster Activation Finished</strong>
        <div style="font-size:12px;color:var(--muted);margin-top:4px;">All predicted steps for ${monster.name} are resolved or broken.</div>
      </div>
      <div class="hover-actions">
        <button id="hoverUndoBtn" ${undoStack.length ? '' : 'disabled'}>↩ Undo Last</button>
        <button id="hoverReevalBtn">🔄 Re-Evaluate</button>
        <button class="solve-btn" id="hoverFinishBtn">✔ Finish</button>
      </div>
    `;
    document.getElementById('hoverUndoBtn')?.addEventListener('click', popUndoSnapshot);
    document.getElementById('hoverReevalBtn').addEventListener('click', () => {
      state.activePlan = buildMonsterActivationPlan(monster, state.board, state.figures);
      renderAll();
    });
    document.getElementById('hoverFinishBtn').addEventListener('click', () => {
      if (!state.activatedIds.includes(monster.id)) state.activatedIds.push(monster.id);
      state.activePlan = null;
      state.hoverBoxPos = null;
      state.selectedFigureId = null;
      saveState();
      renderAll();
    });
    return;
  }

  const cardTypeClass = curStep.isFU ? 'is-fu' : curStep.movePlan ? 'is-move' : 'is-attack';
  const symEntries = Object.entries(curStep.symbolAbilities || {});
  const diceHtml = curStep.dicePool && curStep.dicePool.length ? `
    <div class="dice-inline-row">
      <span style="font-size:11px;color:var(--muted);font-weight:700;">Dice:</span>
      ${curStep.rollResult
        ? curStep.rollResult.results.map((r) => `<img src="${r.faceImg}" class="die-face-img" style="width:28px;height:28px;" title="${r.dieKey}" />`).join('')
        : curStep.dicePool.map((k) => `<span class="die-chip-dot" style="background:${DICE_DEFS[k]?.color || '#777'};color:${DICE_DEFS[k]?.textColor || '#fff'};">${k[0].toUpperCase()}</span>`).join('')}
      <button class="small" id="hoverRollBtn" style="margin-left:auto;">🎲 Roll</button>
      ${curStep.rollResult ? `<div style="width:100%;font-size:11px;margin-top:4px;color:var(--accent);">
        Total ATK: <strong>${curStep.rollResult.totalAtk}</strong> • 🛡️${curStep.rollResult.shields} • 📖${curStep.rollResult.books} • 💥${curStep.rollResult.bursts}
      </div>` : ''}
    </div>` : '';

  const curTgt = curStep.targetId ? state.figures.find((f) => f.id === curStep.targetId) : null;
  const outcome = computeStepOutcome(curStep, monster, curTgt, state.board);
  const fuJudges = judgeUpcomingFUs(plan, curIdx, curStep, outcome);
  const nextIsFU = fuJudges.some((j) => !j.shouldBreak);

  let reactionHtml = '';
  const isAtkOrSpell = !curStep.movePlan && !curStep.displacePlans?.length && (curStep.type?.includes('attack') || curStep.type?.includes('spell') || curStep.dicePool?.length);
  if (isAtkOrSpell && curTgt) {
    const out = curStep.outcome || { atkMod: 0, dmgMod: 0 };
    if (outcome.isSpell) {
      const conv = outcome.convCheck;
      reactionHtml = `
        <div class="hover-outcome-box" style="margin-top:6px;padding:6px 8px;border-radius:6px;background:rgba(124,137,166,0.12);border:1px solid var(--border);font-size:11px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <strong>🛡 ${curTgt.name} Conviction vs Force ${outcome.spellForce}</strong>
            <button class="small" id="hoverConvRollBtn">🎲 Roll Conviction</button>
          </div>
          ${conv ? `
            <div style="margin-top:4px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${conv.rolled.results.map((r) => `<img src="${r.faceImg}" class="die-face-img" style="width:24px;height:24px;" title="${r.dieKey}" />`).join('')}
              <span>Total: <strong>${conv.rolled.totalAtk}</strong></span>
              <span class="badge" style="border-color:${conv.passed ? 'var(--success)' : 'var(--danger)'};color:${conv.passed ? '#8ff5c0' : '#ffb4b4'};">${conv.passed ? '✓ PASSED' : '✕ FAILED'}</span>
            </div>
            ${outcome.finalDmg > 0 ? `
              <div style="margin-top:4px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <span>DMG: <strong>${outcome.finalDmg}</strong>${outcome.armorAbsorb ? ` (after ${outcome.armorAbsorb} Arm)` : ''}</span>
                <button class="small ${outcome.applied ? '' : 'danger'}" id="hoverApplyDmgBtn" ${outcome.applied ? 'disabled' : ''}>${outcome.applied ? '✔ Applied' : `💥 Apply -${outcome.finalDmg} HP`}</button>
              </div>` : ''}` : '<div style="margin-top:3px;color:var(--muted);">Roll target Conviction dice to resolve Spell Force.</div>'}
        </div>`;
    } else if (outcome.hasRoll) {
      const dodgeInfo = curStep.outcome?.dodged;
      const badgeColor = outcome.dodged ? '#38bdf8' : outcome.hit ? '#ef4444' : '#94a3b8';
      const badgeText = outcome.dodged ? '🛡 DODGED!' : outcome.hit ? '🎯 HIT!' : '💨 MISS';
      reactionHtml = `
        <div class="hover-outcome-box" style="margin-top:6px;padding:6px 8px;border-radius:6px;background:rgba(124,137,166,0.12);border:1px solid var(--border);font-size:11px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:5px;flex-wrap:wrap;">
            <span>ATK <strong>${outcome.totalAtk}</strong> vs ${curTgt.name} Def <strong>${outcome.effDef}</strong></span>
            <span class="badge" style="border-color:${badgeColor};color:${badgeColor};font-weight:800;">${badgeText}</span>
          </div>
          <div style="margin-top:4px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
            <span style="color:var(--muted);">ATK:</span>
            <button class="small" id="hoverAtkM1" style="padding:0 5px;">-1</button>
            <button class="small" id="hoverAtkP1" style="padding:0 5px;">+1</button>
            ${outcome.canDodge
              ? `<button class="small" id="hoverDodgeBtn" style="margin-left:auto;">🎲 Roll Dodge</button>`
              : `<span style="margin-left:auto;font-size:10px;color:#ffd08a;">${outcome.dodgeBlockReason}</span>`}
          </div>
          ${dodgeInfo ? `
            <div style="margin-top:4px;display:flex;align-items:center;gap:5px;">
              <img src="${dodgeInfo.rolled.results[0].faceImg}" class="die-face-img" style="width:22px;height:22px;" />
              <span>Dodge: <strong>+${dodgeInfo.bonus} Def</strong>${dodgeInfo.rolled.skulls ? ' (💀 Skull = 0)' : ''}</span>
            </div>` : ''}
          ${outcome.hit ? `
            <div style="margin-top:4px;padding-top:4px;border-top:1px dashed var(--border);display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
              <span>DMG: ${outcome.hitDiff}(Diff)${outcome.symPhys ? `+${outcome.symPhys}P` : ''}${outcome.armorAbsorb ? `−${outcome.armorAbsorb}Arm` : ''}${outcome.symMagic ? `+${outcome.symMagic}M` : ''}${outcome.symIrred ? `+${outcome.symIrred}Irr` : ''}${out.dmgMod ? (out.dmgMod > 0 ? `+${out.dmgMod}` : out.dmgMod) : ''} = <strong>${outcome.finalDmg}</strong></span>
              <button class="small" id="hoverDmgM1" style="padding:0 5px;">-1</button>
              <button class="small" id="hoverDmgP1" style="padding:0 5px;">+1</button>
              <button class="small ${outcome.applied ? '' : 'danger'}" id="hoverApplyDmgBtn" style="margin-left:auto;" ${outcome.applied || outcome.finalDmg <= 0 ? 'disabled' : ''}>${outcome.applied ? '✔ Applied' : `💥 -${outcome.finalDmg} HP`}</button>
            </div>` : ''}
        </div>`;
    }
  }

  const upcomingFuHtml = fuJudges.length ? `
    <div class="upcoming-fu-preview" style="margin-top:6px;padding:6px 8px;border-radius:6px;background:rgba(240,180,76,0.10);border:1px dashed rgba(240,180,76,0.55);font-size:11px;line-height:1.35;">
      <strong style="color:var(--accent);">🔗 Next FU (${fuJudges.length}):</strong>
      ${fuJudges.map((j) => `
        <div style="margin-top:2px;color:${j.shouldBreak ? 'var(--muted)' : 'var(--text)'};">
          • <span style="color:#ffd88a;">[${j.step.kindLabel}]</span>
          <span class="badge" style="font-size:9px;padding:0 4px;border-color:${j.shouldBreak ? 'var(--danger)' : 'var(--success)'};color:${j.shouldBreak ? '#ffb4b4' : '#8ff5c0'};">${j.shouldBreak ? `⛔ ${j.reason}` : `✔ ${j.reason}`}</span>
          ${j.step.summary}
        </div>`).join('')}
    </div>` : '';
  const displaceSummaryHtml = curStep.displacePlans?.length
    ? `<div style="margin-top:5px;font-size:11px;color:#ffd08a;">${curStep.displacePlans[0].kind === 'push' ? '💨 Push' : '🧲 Pull'}: ${curStep.displacePlans.map((d) => `<strong>${d.targetName}</strong> (${d.from.col},${d.from.row}) → (${d.to.col},${d.to.row})`).join(' • ')}</div>`
    : '';
  const solveText = curStep.movePlan
    ? `✅ Move to (${curStep.movePlan.to.col},${curStep.movePlan.to.row})`
    : curStep.displacePlans?.length === 1
      ? `✅ ${curStep.displacePlans[0].kind === 'push' ? 'Push' : 'Pull'} ${curStep.displacePlans[0].targetName} → (${curStep.displacePlans[0].to.col},${curStep.displacePlans[0].to.row})`
      : curStep.displacePlans?.length > 1
        ? `✅ ${curStep.displacePlans[0].kind === 'push' ? 'Push' : 'Pull'} Targets (×${curStep.displacePlans.length})`
        : curStep.isFU
          ? '✅ Resolve FU Skill'
          : nextIsFU
            ? '✅ Hit → Next FU Link'
            : '✅ Solve Next Step';

  const breakText = curStep.isFU
    ? '⛔ Break FU Chain'
    : '⛔ Break / Interrupt Chain';

  body.innerHTML = `
    <div class="chain-pills">${pillsHtml}</div>
    <div class="active-step-card ${cardTypeClass}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
        <span style="font-size:10px;font-weight:800;text-transform:uppercase;color:${curStep.isFU ? 'var(--accent)' : 'var(--info)'};">
          Step ${curIdx + 1}/${plan.steps.length} • ${curStep.kindLabel}
        </span>
        <span style="font-size:10px;color:var(--muted);">Branch ${curStep.branchIndex}</span>
      </div>
      <div style="font-size:10px;color:var(--muted);margin-bottom:4px;"><em>${curStep.branchCondition}</em></div>
      <div style="font-size:13px;font-weight:700;line-height:1.4;color:var(--text);">${curStep.summary}</div>
      ${curStep.targetName ? `<div style="margin-top:5px;font-size:11px;color:#ffb4b4;">🎯 Target: <strong>${curStep.targetName}</strong> <span style="color:var(--muted);">(${curStep.targetReason || ''})</span></div>` : ''}
      ${curStep.movePlan ? `<div style="margin-top:5px;font-size:11px;color:#8ff5c0;">📍 Path: <strong>(${curStep.movePlan.from.col},${curStep.movePlan.from.row}) → (${curStep.movePlan.to.col},${curStep.movePlan.to.row})</strong> (${curStep.movePlan.cost} Mv)</div>` : ''}
      ${displaceSummaryHtml}
      ${symEntries.length && !curStep.movePlan ? `<div style="margin-top:5px;font-size:10px;color:#ffd88a;">✦ Symbols: ${symEntries.map(([k, v]) => `${k}: ${v}`).join(' • ')}</div>` : ''}
      ${diceHtml}
      ${reactionHtml}
      ${upcomingFuHtml}
    </div>
    <div class="hover-actions">
      <button class="solve-btn" id="hoverSolveBtn">${solveText}</button>
      <button class="break-btn" id="hoverBreakBtn" title="Break Follow-Up chain (Dodged, Missed, Immune, or Adventurer ability)">${breakText}</button>
    </div>
    <div style="display:flex;gap:6px;">
      <button class="small" id="hoverUndoBtn" style="flex:1;" ${undoStack.length ? '' : 'disabled'}>↩ Undo Step</button>
      <button class="small" id="hoverStopAllBtn" style="flex:1;">⏹ Break All Remaining</button>
    </div>
  `;

  document.getElementById('hoverSolveBtn').addEventListener('click', solveCurrentStep);
  document.getElementById('hoverBreakBtn').addEventListener('click', () => breakCurrentChain(false));
  document.getElementById('hoverStopAllBtn').addEventListener('click', () => breakCurrentChain(true));
  document.getElementById('hoverUndoBtn')?.addEventListener('click', popUndoSnapshot);
  document.getElementById('hoverRollBtn')?.addEventListener('click', rollCurrentStepDice);
  document.getElementById('hoverAtkM1')?.addEventListener('click', () => { ensureStepOutcome(curStep).atkMod -= 1; saveState(); renderHoverBox(); });
  document.getElementById('hoverAtkP1')?.addEventListener('click', () => { ensureStepOutcome(curStep).atkMod += 1; saveState(); renderHoverBox(); });
  document.getElementById('hoverDmgM1')?.addEventListener('click', () => { ensureStepOutcome(curStep).dmgMod -= 1; saveState(); renderHoverBox(); });
  document.getElementById('hoverDmgP1')?.addEventListener('click', () => { ensureStepOutcome(curStep).dmgMod += 1; saveState(); renderHoverBox(); });
  document.getElementById('hoverDodgeBtn')?.addEventListener('click', () => {
    if (!curTgt) return;
    const rolled = rollDicePool(['black']);
    const bonus = rolled.skulls > 0 ? 0 : rolled.shields;
    ensureStepOutcome(curStep).dodged = { rolled, bonus };
    addLog(`🛡 ${curTgt.name} rolled Dodge (Black): +${bonus} Def${rolled.skulls ? ' (💀 Skull = 0)' : ''}.`);
    saveState();
    renderHoverBox();
  });
  document.getElementById('hoverConvRollBtn')?.addEventListener('click', () => {
    if (!curTgt) return;
    const dice = curTgt.conviction?.length ? curTgt.conviction : ['purple', 'purple'];
    const rolled = rollDicePool(dice);
    const passed = rolled.totalAtk >= outcome.spellForce;
    ensureStepOutcome(curStep).convCheck = { rolled, passed };
    addLog(`✨ ${curTgt.name} Conviction Check (${rolled.totalAtk} vs Force ${outcome.spellForce}) → ${passed ? 'PASSED' : 'FAILED'}.`);
    saveState();
    renderHoverBox();
  });
  document.getElementById('hoverApplyDmgBtn')?.addEventListener('click', () => {
    if (!curTgt || outcome.finalDmg <= 0) return;
    pushUndoSnapshot();
    applyStepDamageToTarget(curStep, curTgt, outcome);
    saveState();
    renderAll();
  });
}

// ==================== ADVENTURER CARD HOLDER, STAT COUNTER & SHOP ====================
let shopUiState = {
  subTab: 'gear', // 'gear' | 'upgrade' | 'disc'
  gearSlotFilter: 'All',
  gearTierFilter: 'All',
  discTreeFilter: 'All',
  discLvlFilter: 'All',
  search: '',
  selectedUpgradeTargetUid: '',
};

function getSelectedAdventurer() {
  const sel = state.figures.find((f) => f.id === state.selectedFigureId && f.team === 'adv');
  return sel || state.figures.find((f) => f.team === 'adv') || null;
}

function renderAdvStatSteppersHtml(adv, compact = false) {
  const iconImg = (src, title) => `<img src="${src}" class="game-stat-icon ${compact ? 'sm' : ''}" alt="${title}" title="${title}" />`;
  const stats = [
    { key: 'hp', icon: iconImg('public/icons/health.png', 'Current Health (HP)'), title: 'Current HP', step: 1, min: 0, max: 999 },
    { key: 'maxHp', icon: `${iconImg('public/icons/health.png', 'Max Health')}<sup style="font-size:8px;color:var(--muted);">M</sup>`, title: 'Max HP', step: 1, min: 1, max: 999 },
    { key: 'defense', icon: iconImg('public/icons/defense.png', 'Defense'), title: 'Defense', step: 1, min: 0, max: 40 },
    { key: 'armor', icon: iconImg('public/icons/armor.png', 'Armor'), title: 'Armor', step: 1, min: 0, max: 40 },
    { key: 'movement', icon: iconImg('public/icons/movement.png', 'Movement'), title: 'Movement', step: 1, min: 0, max: 30 },
    { key: 'sp', icon: iconImg('public/icons/sp.png', 'Stamina Points (SP)'), title: 'Stamina Points (SP)', step: 1, min: 0, max: 20 },
    { key: 'gold', icon: '<span title="Gold" style="font-size:12px;">💰</span>', title: 'Gold', step: compact ? 5 : 10, min: 0, max: 99999 },
    { key: 'xp', icon: '<span title="Experience (XP)" style="font-size:12px;">⭐</span>', title: 'Experience (XP)', step: 1, min: 0, max: 999 },
  ];
  if (compact) {
    return `<div class="insp-stat-compact-grid">
      ${stats.map((s) => `
        <div class="insp-stat-mini" title="${s.title}">
          <span style="display:inline-flex;align-items:center;gap:1px;">${s.icon}</span>
          <div class="insp-stepper">
            <button data-statdec="${s.key}" data-step="${s.step}">−</button>
            <strong style="color:${s.key === 'gold' ? '#f6cf7f' : s.key === 'xp' ? '#9cd6ff' : 'var(--text)'};">${adv[s.key] ?? 0}</strong>
            <button data-statinc="${s.key}" data-step="${s.step}">+</button>
          </div>
        </div>`).join('')}
    </div>`;
  }
  return `<div class="stat-stepper-row">
    ${stats.map((s) => `
      <div class="stat-stepper-pill" title="${s.title}">
        <span style="display:inline-flex;align-items:center;gap:2px;">${s.icon}</span>
        <button class="small" data-statdec="${s.key}" data-step="${s.step}">−</button>
        <input type="number" data-statinp="${s.key}" value="${adv[s.key] ?? 0}" min="${s.min}" max="${s.max}" />
        <button class="small" data-statinc="${s.key}" data-step="${s.step}">+</button>
      </div>`).join('')}
  </div>`;
}

function renderAdvBasicInfoHtml(adv, compact = false) {
  const a = adv.attributes || { presence: 3, lore: 3, agility: 3, perception: 3, strength: 3 };
  const attrs = [
    { key: 'presence', label: 'Presence', icon: 'public/icons/presence.png', color: '#d8b4fe' },
    { key: 'lore', label: 'Lore', icon: 'public/icons/lore.png', color: '#7dd3fc' },
    { key: 'agility', label: 'Agility', icon: 'public/icons/agility.png', color: '#86efac' },
    { key: 'perception', label: 'Perception', icon: 'public/icons/perception.png', color: '#fdba74' },
    { key: 'strength', label: 'Strength', icon: 'public/icons/strength.png', color: '#fca5a5' },
  ];
  const convDice = (adv.conviction || ['purple', 'purple']).map((d) => `<img src="public/dice/${d}_0.png" alt="${d}" title="Conviction: ${d}" style="${compact ? 'width:16px;height:16px;' : ''}" />`).join('');
  const castDice = adv.casting?.length
    ? adv.casting.map((d) => `<img src="public/dice/${d}_0.png" alt="${d}" title="Casting: ${d}" style="${compact ? 'width:16px;height:16px;' : ''}" />`).join('')
    : '<span style="color:var(--muted);font-size:10px;">—</span>';
  const skills = adv.innateSkills || [];

  if (compact) {
    return `
      <div class="adv-basic-compact">
        <div class="adv-basic-row1">
          <div class="adv-mini-attrs">
            ${attrs.map((at) => `
              <div class="adv-mini-attr" title="${at.label}: ${a[at.key] ?? 0}">
                <img src="${at.icon}" alt="${at.label}" />
                <span style="color:${at.color};">${a[at.key] ?? 0}</span>
              </div>`).join('')}
          </div>
          <div class="adv-dice-group" style="font-size:10px;">
            <span style="color:var(--muted);">Conv</span>${convDice}
            <span style="color:var(--muted);margin-left:3px;">Cast</span>${castDice}
          </div>
        </div>
        ${skills.map((sk) => `
          <div class="adv-skill-line">
            <strong style="color:var(--accent);">${sk.name}</strong>
            <span class="adv-skill-cond">${sk.condition}</span>
            <span>${sk.effect}</span>
          </div>`).join('')}
      </div>`;
  }

  return `
    <div class="adv-basic-card">
      <div style="font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:0.5px;color:var(--accent);">Adventurer Basic Info</div>
      <div class="adv-attr-strip">
        ${attrs.map((at) => `
          <div class="adv-attr-pill" title="${at.label}: ${a[at.key] ?? 0}">
            <img src="${at.icon}" class="game-stat-icon sm" alt="${at.label}" />
            <span style="color:${at.color};">${a[at.key] ?? 0}</span>
          </div>`).join('')}
      </div>
      <div class="adv-dice-row">
        <div class="adv-dice-group">
          <strong style="color:var(--muted);">Conviction:</strong>
          ${convDice}
        </div>
        <div class="adv-dice-group">
          <strong style="color:var(--muted);">Casting:</strong>
          ${castDice}
        </div>
      </div>
      ${skills.length ? `
        <div class="adv-skills-box">
          ${skills.map((sk) => `
            <div class="adv-skill-item">
              <div class="adv-skill-head">
                <strong style="color:var(--accent);">${sk.name}</strong>
                <span class="adv-skill-cond">${sk.condition}</span>
              </div>
              <div style="color:#d4dce9;">${sk.effect}</div>
            </div>`).join('')}
        </div>` : ''}
    </div>
  `;
}

function renderSlottedCardHtml(card, area, opts = {}) {
  const showBack = card.flipped && card.back;
  const imgSrc = showBack ? card.back : card.front;
  const isDisc = area === 'disc';
  const isPack = area === 'pack';
  const attachedUpgrades = !isDisc ? (card.upgrades || []) : [];

  const thirdBtn = isDisc
    ? `<button class="small danger" data-cardact="remove" data-area="disc" data-cuid="${card.uid}" title="Unlearn Discipline${card.paidXp ? ` (refund +${card.paidXp} XP)` : ''}">Unlearn</button>`
    : isPack
      ? `<button class="small primary" data-cardact="equip" data-area="pack" data-cuid="${card.uid}" title="Equip from Pack (1 SP Re-Equip)">Equip</button>`
      : `<button class="small" data-cardact="topack" data-area="equipped" data-cuid="${card.uid}" title="Store in Pack (1 SP Re-Equip)">Pack</button>`;

  const sellPrice = !isDisc ? getItemSellPrice(card) : 0;
  const manageRow = isDisc ? '' : (!opts.compact
    ? `<div class="v-slot-btns-sub">
        <button class="small" data-cardact="sell" data-area="${area}" data-cuid="${card.uid}" title="Sell for +${sellPrice} Gold">💰 +${sellPrice}g</button>
        <button class="small danger" data-cardact="remove" data-area="${area}" data-cuid="${card.uid}" title="${card.slot === 'Consumable' ? 'Discard Consumable' : 'Drop / Remove Item'}">🗑 ${card.slot === 'Consumable' ? 'Discard' : 'Drop'}</button>
      </div>`
    : (card.slot === 'Consumable'
      ? `<div class="v-slot-btns-sub single">
          <button class="small danger" data-cardact="remove" data-area="${area}" data-cuid="${card.uid}" title="Discard Consumable">🗑 Discard</button>
        </div>`
      : ''));

  return `
    <div class="v-slot-cell ${isDisc ? 'is-disc' : ''} ${opts.span2 ? 'span-2' : ''} ${card.exhausted ? 'is-exhausted' : ''}">
      <div class="v-slot-art-wrap" data-cardzoom="${card.uid}" data-area="${area}" title="Click to zoom ${card.name.replace(/"/g, '&quot;')}">
        <img src="${imgSrc}" alt="${card.name.replace(/"/g, '&quot;')}" />
      </div>
      <div class="v-slot-btns">
        <button class="small ${card.exhausted ? 'active-state' : ''}" data-cardact="exhaust" data-area="${area}" data-cuid="${card.uid}" title="Exhaust / Ready">${card.exhausted ? 'Ready' : 'Exh'}</button>
        ${card.back ? `<button class="small ${card.flipped ? 'active-state' : ''}" data-cardact="flip" data-area="${area}" data-cuid="${card.uid}" title="Flip Front / Back">Flip</button>` : '<button class="small" disabled>Flip</button>'}
        ${thirdBtn}
      </div>
      ${manageRow}
      ${attachedUpgrades.length ? `
        <div class="slot-upgrades-row">
          ${attachedUpgrades.map((u) => `
            <span class="slot-upg-chip ${u.exhausted ? 'exhausted' : ''}">
              <span>🔧 ${u.name}</span>
              <button data-upgact="exhaust" data-cuid="${card.uid}" data-uuid="${u.uid}">${u.exhausted ? 'Rdy' : 'Exh'}</button>
              <button data-upgact="zoom" data-cuid="${card.uid}" data-uuid="${u.uid}">🔍</button>
              <button data-upgact="remove" data-cuid="${card.uid}" data-uuid="${u.uid}">✕</button>
            </span>`).join('')}
        </div>` : ''}
    </div>`;
}

function renderEmptySlotHtml(title, hint = 'Empty', compact = false) {
  return `<div class="v-slot-empty" style="${compact ? 'min-height:70px;padding:6px;' : ''}"><strong style="font-size:10px;color:var(--accent);">${title}</strong><span>${hint}</span></div>`;
}

function renderAdvBucketsHtml(adv, compact = false) {
  const u = getSlotUsage(adv);
  const bySlot = (slot) => adv.equipped.filter((i) => getEffectiveItemSlot(i) === slot);
  const discItems = adv.disciplines.slice().sort((a, b) => a.level - b.level || a.tree.localeCompare(b.tree));
  const weapons = bySlot('Weapon');
  const armors = bySlot('Armor');
  const cores = bySlot('Core');
  const accessories = bySlot('Accessory');
  const relics = bySlot('Relic');
  const consumables = bySlot('Consumable');
  const familiars = bySlot('Familiar');
  const companions = bySlot('Companion');
  const packItems = adv.pack;

  // Row 2: Weapons (2 per line — 2H keeps 1H card size & leaves second slot blank)
  let weaponsGridHtml = '';
  if (weapons[0] && getEffectiveItemHands(weapons[0]) >= 2) {
    weaponsGridHtml = `${renderSlottedCardHtml(weapons[0], 'equipped', { compact })}${renderEmptySlotHtml('⚔️ 2H Occupied', '2-Handed Weapon', compact)}`;
  } else {
    weaponsGridHtml = [0, 1].map((idx) => (weapons[idx]
      ? renderSlottedCardHtml(weapons[idx], 'equipped', { compact })
      : renderEmptySlotHtml('⚔️ Weapon', '1H Empty', compact))).join('');
  }

  return `
    <!-- 1. Disciplines FIRST (2 per line, Landscape) -->
    <div class="slot-bucket">
      <div class="slot-bucket-head">
        <strong>📖 Disciplines</strong>
        <span class="slot-limit-pill">${discItems.length} Learned</span>
      </div>
      <div class="holder-grid-2">
        ${discItems.length
          ? discItems.map((d) => renderSlottedCardHtml(d, 'disc', { compact })).join('')
          : `${renderEmptySlotHtml('📖 Discipline', 'None learned', compact)}${renderEmptySlotHtml('📖 Discipline', 'Unlimited', compact)}`}
      </div>
    </div>

    <!-- 2. Weapons (2 per line) -->
    <div class="slot-bucket">
      <div class="slot-bucket-head">
        <strong>⚔️ Weapons</strong>
        <span class="slot-limit-pill ${u.handsUsed >= u.handsMax ? 'full' : ''}">${u.handsUsed}/${u.handsMax} Hands</span>
      </div>
      <div class="holder-grid-2">${weaponsGridHtml}</div>
    </div>

    <!-- 3. Armor beside Core (1 line) -->
    <div class="slot-bucket">
      <div class="slot-bucket-head">
        <strong>🛡 Armor &amp; 💠 Core</strong>
        <span class="slot-limit-pill">Armor ${u.armorCount}/1 · Core ${u.coreCount}/1</span>
      </div>
      <div class="holder-grid-2">
        ${armors[0] ? renderSlottedCardHtml(armors[0], 'equipped', { compact }) : renderEmptySlotHtml('🛡 Armor', '0/1', compact)}
        ${cores[0] ? renderSlottedCardHtml(cores[0], 'equipped', { compact }) : renderEmptySlotHtml('💠 Core', '0/1', compact)}
      </div>
    </div>

    <!-- 4. Accessory beside Relic #1, then Relics #2 & #3 (2 per line) -->
    <div class="slot-bucket">
      <div class="slot-bucket-head">
        <strong>💍 Accessory &amp; 🏺 Relics</strong>
        <span class="slot-limit-pill">Acc ${u.accessoryCount}/1 · Rel ${u.relicCount}/3</span>
      </div>
      <div class="holder-grid-2" style="margin-bottom:7px;">
        ${accessories[0] ? renderSlottedCardHtml(accessories[0], 'equipped', { compact }) : renderEmptySlotHtml('💍 Accessory', '0/1', compact)}
        ${relics[0] ? renderSlottedCardHtml(relics[0], 'equipped', { compact }) : renderEmptySlotHtml('🏺 Relic', 'Empty', compact)}
      </div>
      <div class="holder-grid-2">
        ${relics[1] ? renderSlottedCardHtml(relics[1], 'equipped', { compact }) : renderEmptySlotHtml('🏺 Relic', 'Empty', compact)}
        ${relics[2] ? renderSlottedCardHtml(relics[2], 'equipped', { compact }) : renderEmptySlotHtml('🏺 Relic', 'Empty', compact)}
      </div>
    </div>

    <!-- 5. Consumables (3 per line) -->
    <div class="slot-bucket">
      <div class="slot-bucket-head">
        <strong>🧪 Consumables</strong>
        <span class="slot-limit-pill ${u.consumableCount >= u.consumableMax ? 'full' : ''}">${u.consumableCount}/${u.consumableMax}</span>
      </div>
      <div class="holder-grid-3">
        ${[0, 1, 2].map((idx) => (consumables[idx]
          ? renderSlottedCardHtml(consumables[idx], 'equipped', { compact })
          : renderEmptySlotHtml('🧪 Cons', 'Empty', compact))).join('')}
      </div>
    </div>

    <!-- 6. Familiar beside Companion (2 per line) -->
    <div class="slot-bucket">
      <div class="slot-bucket-head">
        <strong>🐾 Familiar &amp; 🤝 Companion</strong>
        <span class="slot-limit-pill">Fam ${u.familiarCount}/1 · Comp ${u.companionCount}/1</span>
      </div>
      <div class="holder-grid-2">
        ${familiars[0] ? renderSlottedCardHtml(familiars[0], 'equipped', { compact }) : renderEmptySlotHtml('🐾 Familiar', '0/1', compact)}
        ${companions[0] ? renderSlottedCardHtml(companions[0], 'equipped', { compact }) : renderEmptySlotHtml('🤝 Companion', '0/1', compact)}
      </div>
    </div>

    <!-- 7. Stored Pack (3 per line, exempt from equipped limits) -->
    <div class="slot-bucket pack-bucket">
      <div class="slot-bucket-head">
        <strong>🎒 Stored Pack</strong>
        <span class="slot-limit-pill ${u.packCount >= u.packMax ? 'full' : ''}">${u.packCount}/${u.packMax} Stored</span>
      </div>
      <div class="holder-grid-3">
        ${[0, 1, 2].map((idx) => (packItems[idx]
          ? renderSlottedCardHtml(packItems[idx], 'pack', { compact })
          : renderEmptySlotHtml('🎒 Pack', 'Empty', compact))).join('')}
      </div>
    </div>
  `;
}

function bindAdvHolderEvents(container, adv) {
  if (!container || !adv) return;
  const getList = (area) => (area === 'pack' ? adv.pack : area === 'disc' ? adv.disciplines : adv.equipped);

  const applyStat = (key, nextVal) => {
    const num = Math.max(0, Number(nextVal) || 0);
    adv[key] = key === 'maxHp' ? Math.max(1, num) : num;
    if (key === 'hp' && adv.hp > adv.maxHp) adv.hp = adv.maxHp;
    saveState();
    renderBoard();
    renderInspector();
    if (state.mode === 'party') state.mode = 'sim';
  };

  container.querySelectorAll('[data-statdec]').forEach((b) => {
    b.addEventListener('click', () => applyStat(b.dataset.statdec, (adv[b.dataset.statdec] || 0) - Number(b.dataset.step || 1)));
  });
  container.querySelectorAll('[data-statinc]').forEach((b) => {
    b.addEventListener('click', () => applyStat(b.dataset.statinc, (adv[b.dataset.statinc] || 0) + Number(b.dataset.step || 1)));
  });
  container.querySelectorAll('[data-statinp]').forEach((inp) => {
    inp.addEventListener('change', () => applyStat(inp.dataset.statinp, inp.value));
  });

  container.querySelectorAll('[data-cardzoom]').forEach((img) => {
    img.addEventListener('click', () => {
      const card = getList(img.dataset.area).find((c) => c.uid === img.dataset.cardzoom);
      if (card) window.openZoomModal(card.name, card.front, card.back || '', { showingBack: card.flipped, sub: card.slot || card.tree });
    });
  });

  container.querySelectorAll('[data-cardact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.cardact;
      const area = btn.dataset.area;
      const cuid = btn.dataset.cuid;
      const list = getList(area);
      const idx = list.findIndex((c) => c.uid === cuid);
      if (idx < 0) return;
      const card = list[idx];

      if (act === 'tap') {
        card.tapped = !card.tapped;
      } else if (act === 'exhaust') {
        card.exhausted = !card.exhausted;
      } else if (act === 'flip') {
        if (area === 'equipped' && (card.backSlot || card.backHands !== null)) {
          const tempAdv = { ...adv, equipped: adv.equipped.filter((_, i) => i !== idx) };
          const flippedCard = { ...card, flipped: !card.flipped };
          const chk = canEquipItem(tempAdv, flippedCard);
          if (!chk.ok) { addLog(`⚠️ Cannot flip ${card.name} to ${getEffectiveItemSlot(flippedCard)}: ${chk.reason}`); renderAll(); return; }
        }
        card.flipped = !card.flipped;
      } else if (act === 'topack') {
        const chk = canStoreInPack(adv, card);
        if (!chk.ok) { addLog(`⚠️ ${chk.reason}`); renderInspector(); return; }
        adv.equipped.splice(idx, 1);
        adv.pack.push(card);
        addLog(`🎒 ${adv.name} stored ${card.name} in Pack (${adv.pack.length}/${PACK_CAPACITY}).`);
      } else if (act === 'equip') {
        const chk = canEquipItem(adv, card);
        if (!chk.ok) { addLog(`⚠️ ${chk.reason}`); renderInspector(); return; }
        adv.pack.splice(idx, 1);
        adv.equipped.push(card);
        addLog(`⬆ ${adv.name} Re-Equipped ${card.name} from Pack.`);
      } else if (act === 'sell') {
        const price = getItemSellPrice(card);
        list.splice(idx, 1);
        adv.gold += price;
        addLog(`💰 ${adv.name} sold ${card.name} for +${price} Gold (Gold: ${adv.gold}g).`);
      } else if (act === 'remove') {
        list.splice(idx, 1);
        if (area === 'disc' && card.paidXp > 0) {
          adv.xp += card.paidXp;
          addLog(`📖 Removed ${card.name} from ${adv.name} (refunded +${card.paidXp} XP).`);
        } else {
          addLog(`🗑 Removed ${card.name} from ${adv.name}.`);
        }
      }
      saveState();
      renderAll();
    });
  });

  container.querySelectorAll('[data-upgact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.upgact;
      const parent = [...adv.equipped, ...adv.pack].find((c) => c.uid === btn.dataset.cuid);
      if (!parent || !Array.isArray(parent.upgrades)) return;
      const uIdx = parent.upgrades.findIndex((u) => u.uid === btn.dataset.uuid);
      if (uIdx < 0) return;
      const upg = parent.upgrades[uIdx];
      if (act === 'exhaust') upg.exhausted = !upg.exhausted;
      else if (act === 'zoom') window.openZoomModal(upg.name, upg.front, upg.back || '', { sub: `${upg.upgradeTarget} Upgrade` });
      else if (act === 'remove') {
        parent.upgrades.splice(uIdx, 1);
        addLog(`🔧 Detached ${upg.name} from ${parent.name}.`);
      }
      saveState();
      renderAll();
    });
  });
}

function renderInspector() {
  const content = document.getElementById('tabContent');
  const fig = state.figures.find((f) => f.id === state.selectedFigureId) || null;
  const monDef = fig && fig.team === 'monster' ? MONSTERS_BY_ID[fig.defId] : null;
  const isAdv = fig && fig.team === 'adv';

  const primaryTabBtn = document.querySelector('.inspector .tab-btn[data-tab="ai"]');
  if (primaryTabBtn) {
    primaryTabBtn.textContent = isAdv ? '🎒 Slots & Stats' : '🤖 AI Flowchart';
  }

  document.querySelectorAll('.inspector .tab-btn').forEach((b) => {
    const active = b.dataset.tab === state.activeTab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  const logBadge = document.getElementById('logTabBadge');
  if (logBadge) logBadge.textContent = String(state.logs.length);

  if (state.activeTab === 'ai') {
    if (isAdv) {
      content.innerHTML = `
        <div class="unit-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong style="color:${fig.color || 'var(--accent)'};font-size:15px;">♟ ${fig.fullName || fig.name} (Adventurer)</strong>
            <span style="font-size:11px;color:var(--muted);">(${fig.col}, ${fig.row})</span>
          </div>
          <div style="font-size:12px;color:var(--muted);margin-top:6px;">
            Player-controlled miniature. <strong>Tap any square on the map</strong> (or drag) to move.<br/>
            Adjust HP / Def / Armor below so Monster AI resolves damage accurately:
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;">
            <button class="small" id="advHpMinus">HP −1 (${fig.hp}/${fig.maxHp})</button>
            <button class="small" id="advHpPlus">HP +1</button>
            <button class="small" id="advEditBtn">⚙️ Edit Stats / Effects</button>
            <button class="small" id="advClearSelBtn">👁 Unselect</button>
          </div>
        </div>`;
      document.getElementById('advHpMinus')?.addEventListener('click', () => {
        fig.hp = Math.max(0, (fig.hp || 0) - 1);
        saveState();
        renderAll();
      });
      document.getElementById('advHpPlus')?.addEventListener('click', () => {
        fig.hp = Math.min(fig.maxHp || 99, (fig.hp || 0) + 1);
        saveState();
        renderAll();
      });
      document.getElementById('advEditBtn')?.addEventListener('click', () => {
        state.activeTab = 'edit';
        renderAll();
      });
      document.getElementById('advClearSelBtn')?.addEventListener('click', clearSimSelection);
      return;
    }

    if (!fig || !monDef) {
      content.innerHTML = `
        <div class="stats-box">
          <strong>No Unit Selected</strong>
          <p style="font-size:12px;color:var(--muted);">Tap a <strong>Monster</strong> on the map to solve its AI Flowchart &amp; Follow-Up chain, or tap an <strong>Adventurer</strong> token to move it.</p>
        </div>`;
      return;
    }
    const plan = state.activePlan?.monsterId === fig.id ? state.activePlan : buildMonsterActivationPlan(fig, state.board, state.figures);
    content.innerHTML = `
      <div class="unit-card">
        <div class="unit-header">
          <img class="unit-portrait" src="${monDef.cardFront}" style="cursor:zoom-in;" id="inspCardZoom" />
          <div style="flex:1;min-width:0;">
            <strong style="color:var(--accent);font-size:14px;">${monDef.name}</strong>
            <div style="font-size:11px;color:var(--muted);">${monDef.type} • ${monDef.tier} (${monDef.size.w}×${monDef.size.h})</div>
            <div style="font-size:11px;margin-top:4px;">HP <strong>${fig.hp}/${fig.maxHp}</strong> • Def <strong>${fig.defense}</strong> • Mv <strong>${fig.movement}</strong> • Arm <strong>${fig.armor}</strong></div>
            <button class="small primary" id="inspSimBtn" style="margin-top:6px;">🤖 Open Hover Activation Box</button>
          </div>
        </div>
      </div>
      <div class="stats-box">
        <strong style="color:var(--accent);font-size:12px;">Passives &amp; Symbols</strong>
        ${(monDef.passives || []).map((p) => `<div style="font-size:11px;margin-top:4px;"><strong>${p.name}:</strong> ${p.effect}</div>`).join('')}
        ${Object.keys(monDef.symbolAbilities || {}).length ? `<div style="font-size:11px;margin-top:6px;color:#ffd88a;"><strong>Symbols:</strong> ${Object.entries(monDef.symbolAbilities).map(([k, v]) => `${k}: ${v}`).join(' | ')}</div>` : ''}
      </div>
      <div style="font-size:12px;font-weight:700;margin-bottom:6px;color:var(--accent);">Evaluated AI Flowchart</div>
      ${plan.branchDiagnostics.map((bd) => {
        const branchObj = monDef.aiFlowchart.find((x) => x.branch === bd.branch);
        const tag = bd.status === 'matched' ? '<span style="color:var(--success);font-weight:800;">✅ MATCH</span>' : bd.status === 'skipped' ? '<span style="color:var(--muted);">⏭ SKIPPED</span>' : '<span style="color:var(--danger);">❌ FALSE</span>';
        return `<div class="branch-diag ${bd.status}">
          <div style="display:flex;justify-content:space-between;gap:6px;">
            <strong>Branch ${bd.branch}: ${bd.conditionText}</strong>
            ${tag}
          </div>
          <div style="color:var(--muted);margin-top:3px;">${(branchObj?.actions || []).map((a) => `• ${a.desc}${a.followUp ? ` <span style="color:var(--accent);">[${a.followUp.desc}]</span>` : ''}`).join('<br/>')}</div>
          ${bd.continueDown ? '<div style="font-size:10px;color:var(--info);margin-top:2px;">⬇ CONTINUE DOWN</div>' : ''}
        </div>`;
      }).join('')}
    `;
    document.getElementById('inspCardZoom').addEventListener('click', () => window.openZoomModal(monDef.name, monDef.cardFront, monDef.cardBack));
    document.getElementById('inspSimBtn').addEventListener('click', () => {
      state.mode = 'sim';
      state.activePlan = buildMonsterActivationPlan(fig, state.board, state.figures);
      renderAll();
    });
    return;
  }

  if (state.activeTab === 'edit') {
    if (!fig) {
      content.innerHTML = `<div class="stats-box">Select any Monster or Adventurer on the map to adjust its HP, Defense, Armor, Effects, or Burrowed status to match your tabletop.</div>`;
      return;
    }
    content.innerHTML = `
      <div class="unit-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <strong style="color:var(--accent);font-size:14px;">${fig.name} (${fig.team === 'monster' ? 'Monster' : 'Adventurer'})</strong>
          <button class="small danger" id="removeFigBtn">🗑 Remove</button>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:11px;">
          <label>HP: <input type="number" id="edHp" value="${fig.hp}" style="width:100%;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:5px;padding:4px;" /></label>
          <label>Max HP: <input type="number" id="edMaxHp" value="${fig.maxHp}" style="width:100%;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:5px;padding:4px;" /></label>
          <label>Defense: <input type="number" id="edDef" value="${fig.defense}" style="width:100%;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:5px;padding:4px;" /></label>
          <label>Armor: <input type="number" id="edArm" value="${fig.armor}" style="width:100%;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:5px;padding:4px;" /></label>
          <label>Movement: <input type="number" id="edMv" value="${fig.movement}" style="width:100%;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:5px;padding:4px;" /></label>
          ${fig.team === 'monster' ? `<label style="display:flex;align-items:center;gap:6px;margin-top:16px;"><input type="checkbox" id="edBurrow" ${fig.burrowed ? 'checked' : ''} /> Burrowed (Wurms)</label>` : ''}
        </div>
        <div style="margin-top:10px;font-size:11px;font-weight:700;color:var(--accent);">Effects &amp; Tokens (Used by AI targeting!)</div>
        <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:5px;">
          ${ALL_EFFECTS.map((fx) => {
            const on = (fig.effects || []).includes(fx);
            return `<button class="small ${on ? 'primary' : ''}" data-togfx="${fx}">${fx}</button>`;
          }).join('')}
        </div>
      </div>
    `;
    const syncField = (id, key) => {
      document.getElementById(id)?.addEventListener('change', (e) => {
        fig[key] = Number(e.target.value) || 0;
        if (state.activePlan?.monsterId === fig.id && !isPlanInProgress(state.activePlan)) {
          state.activePlan = buildMonsterActivationPlan(fig, state.board, state.figures);
        }
        saveState();
        renderBoard();
        renderHoverBox();
      });
    };
    syncField('edHp', 'hp');
    syncField('edMaxHp', 'maxHp');
    syncField('edDef', 'defense');
    syncField('edArm', 'armor');
    syncField('edMv', 'movement');
    document.getElementById('edBurrow')?.addEventListener('change', (e) => {
      fig.burrowed = e.target.checked;
      if (state.activePlan?.monsterId === fig.id && !isPlanInProgress(state.activePlan)) {
        state.activePlan = buildMonsterActivationPlan(fig, state.board, state.figures);
      }
      saveState();
      renderAll();
    });
    content.querySelectorAll('[data-togfx]').forEach((b) => {
      b.addEventListener('click', () => {
        const fx = b.dataset.togfx;
        if (!fig.effects) fig.effects = [];
        if (fig.effects.includes(fx)) fig.effects = fig.effects.filter((x) => x !== fx);
        else fig.effects.push(fx);
        if (state.activePlan && !isPlanInProgress(state.activePlan)) {
          const m = state.figures.find((x) => x.id === state.activePlan.monsterId);
          if (m) state.activePlan = buildMonsterActivationPlan(m, state.board, state.figures);
        }
        saveState();
        renderAll();
      });
    });
    document.getElementById('removeFigBtn').addEventListener('click', () => {
      state.figures = state.figures.filter((f) => f.id !== fig.id);
      if (state.activePlan?.monsterId === fig.id) state.activePlan = null;
      state.selectedFigureId = null;
      saveState();
      renderAll();
    });
    return;
  }

  // Action Log
  content.innerHTML = `<div style="display:flex;flex-direction:column;gap:5px;">
    ${state.logs.map((l) => `<div style="background:var(--panel-2);border-left:3px solid var(--accent);padding:5px 8px;border-radius:4px;font-size:11px;">${l}</div>`).join('')}
  </div>`;
}

function renderAll() {
  if (state.mode === 'party') state.mode = 'sim';
  const ws = document.querySelector('.workspace');
  ws?.classList.toggle('has-dice-sidebar', state.mode === 'sim');
  renderModeToolbar();
  const reevalBtn = document.getElementById('reevalBtn');
  if (reevalBtn) reevalBtn.style.display = state.mode === 'sim' ? '' : 'none';
  renderBoard();
  renderHoverBox();
  renderDiceTray();
  renderInspector();
  const clrBtn = document.getElementById('clearSelBtn');
  if (clrBtn) clrBtn.style.display = (state.mode === 'sim' && (state.selectedFigureId || state.activePlan)) ? '' : 'none';
}

// ==================== GLOBAL EVENTS & DRAGGABLE HOVER BOX ====================
document.querySelectorAll('#modeTabs .mode-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.mode = btn.dataset.mode;
    saveState();
    renderAll();
  });
});

document.querySelectorAll('.inspector .tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.activeTab = btn.dataset.tab;
    renderInspector();
  });
});

document.addEventListener('keydown', (e) => {
  const zoomOpen = document.getElementById('zoomModal').classList.contains('open');
  if (zoomOpen) {
    if (e.key === 'Escape') { document.getElementById('zoomModal').classList.remove('open'); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); stepZoomList(-1); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); stepZoomList(1); return; }
    if (e.key === 'f' || e.key === 'F') {
      if (zoomState.back) { zoomState.showingBack = !zoomState.showingBack; syncZoomView(); }
      return;
    }
  }
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal.open').forEach((m) => m.classList.remove('open'));
  }
  const tg = (document.activeElement?.tagName || '').toLowerCase();
  if (state.mode === 'map' && state.mapBrush === 'tile' && (e.key === 'r' || e.key === 'R') && tg !== 'input' && tg !== 'textarea') {
    rotateSelectedTile(e.shiftKey ? -90 : 90);
  }
});

document.getElementById('reevalBtn')?.addEventListener('click', () => {
  const f = state.figures.find((x) => x.id === state.selectedFigureId && x.team === 'monster');
  if (f) {
    state.activePlan = buildMonsterActivationPlan(f, state.board, state.figures);
    addLog(`🔄 Re-evaluated AI for ${f.name}.`);
  } else if (state.activePlan?.monsterId) {
    const hm = state.figures.find((x) => x.id === state.activePlan.monsterId && x.team === 'monster');
    if (hm) {
      state.activePlan = buildMonsterActivationPlan(hm, state.board, state.figures);
      addLog(`🔄 Re-evaluated AI for ${hm.name}.`);
    }
  } else {
    addLog('ℹ️ Select a Monster on the board to re-evaluate its AI.');
  }
  renderAll();
});

document.getElementById('newRoundBtn').addEventListener('click', () => {
  state.activatedIds = [];
  (state.initiative || []).forEach((t) => { t.done = false; });
  state.activeInitKey = state.initiative?.[0]?.key || null;
  undoStack = [];
  addLog('🔄 New Round started — cleared ✓ Activated badges & readied all Turn Cards.');
  saveState();
  renderAll();
});

document.getElementById('resetBtn').addEventListener('click', () => {
  localStorage.removeItem(STORAGE_KEY);
  undoStack = [];
  state = loadState();
  document.getElementById('cellHoverInfo').textContent = 'Hover a square to inspect coordinates & terrain';
  renderAll();
});

window.addEventListener('resize', () => {
  fitSimBoard();
  renderHoverBox();
});

document.getElementById('clearSelBtn')?.addEventListener('click', () => clearSimSelection());
document.getElementById('simStageScroll')?.addEventListener('click', (e) => {
  if (state.mode === 'sim' && e.target.id === 'simStageScroll') clearSimSelection();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.mode === 'sim') {
    const anyModal = [...document.querySelectorAll('.modal')].some((m) => m.classList.contains('open'));
    if (!anyModal) clearSimSelection();
  }
});
document.getElementById('zoomInBtn')?.addEventListener('click', () => setMapZoom((state.mapZoom || 1) + 0.25));
document.getElementById('zoomOutBtn')?.addEventListener('click', () => setMapZoom((state.mapZoom || 1) - 0.25));
document.getElementById('zoomResetBtn')?.addEventListener('click', () => setMapZoom(1));
document.getElementById('simStageScroll')?.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  const delta = e.deltaY < 0 ? 0.15 : -0.15;
  setMapZoom((state.mapZoom || 1) + delta);
}, { passive: false });

document.getElementById('hoverCloseBtn').addEventListener('click', () => {
  state.activePlan = null;
  state.hoverBoxPos = null;
  renderAll();
});

window.addEventListener('mouseup', () => { isPaintingMap = false; });

// Allow dragging Deploy Units & Tokens directly from the palette onto the map board!
(() => {
  const boardEl = document.getElementById('simBoard');
  if (!boardEl) return;
  const resolveDropCoords = (e) => {
    const rect = boardEl.getBoundingClientRect();
    const sel = state.deploySelection || {};
    const size = sel.kind === 'monster' ? (MONSTERS_BY_ID[sel.defId]?.size || { w: 1, h: 1 }) : { w: 1, h: 1 };
    const rawCol = Math.floor(((e.clientX - rect.left) / rect.width) * state.board.cols - (size.w - 1) / 2);
    const rawRow = Math.floor(((e.clientY - rect.top) / rect.height) * state.board.rows - (size.h - 1) / 2);
    const col = Math.max(0, Math.min(state.board.cols - size.w, rawCol));
    const row = Math.max(0, Math.min(state.board.rows - size.h, rawRow));
    return { col, row, size };
  };
  boardEl.addEventListener('dragover', (e) => {
    if (state.mode !== 'deploy') return;
    const sel = state.deploySelection;
    if (!sel || sel.kind === 'move') return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const { col, row, size } = resolveDropCoords(e);
    const valid = sel.kind === 'token'
      ? getTerrainAt(col, row) !== 'void'
      : canPlaceAnchor(col, row, size, state.board, state.figures, null, {});
    const ghostEl = document.getElementById('simGhostLayer');
    if (ghostEl) {
      let dg = document.getElementById('simPaletteDropGhost');
      if (!dg) {
        dg = document.createElement('div');
        dg.id = 'simPaletteDropGhost';
        ghostEl.appendChild(dg);
      }
      dg.className = `drag-ghost ${valid ? '' : 'invalid'}`;
      dg.style.left = `${(col / state.board.cols) * 100}%`;
      dg.style.top = `${(row / state.board.rows) * 100}%`;
      dg.style.width = `${(size.w / state.board.cols) * 100}%`;
      dg.style.height = `${(size.h / state.board.rows) * 100}%`;
      dg.textContent = valid ? `(${col},${row})` : 'Blocked';
    }
  });
  boardEl.addEventListener('dragleave', (e) => {
    if (!boardEl.contains(e.relatedTarget)) {
      document.getElementById('simPaletteDropGhost')?.remove();
    }
  });
  boardEl.addEventListener('drop', (e) => {
    document.getElementById('simPaletteDropGhost')?.remove();
    if (state.mode !== 'deploy') return;
    let payload = state.deploySelection;
    try {
      const txt = e.dataTransfer?.getData('text/plain');
      if (txt && txt.startsWith('{')) payload = JSON.parse(txt);
    } catch { /* fallback to state.deploySelection */ }
    if (!payload || payload.kind === 'move') return;
    e.preventDefault();
    state.deploySelection = payload;
    const { col, row } = resolveDropCoords(e);
    deployAtCell(payload.kind, payload.defId, col, row);
  });
})();

// Make the Floating Hover Box ("Hovel Box") cleanly draggable by its header!
(() => {
  const handle = document.getElementById('simHoverDragHandle');
  const box = document.getElementById('simHoverBox');
  const stage = document.getElementById('simStage');
  let dragging = false;
  let offX = 0;
  let offY = 0;
  handle.addEventListener('mousedown', (e) => {
    if (e.target.tagName === 'BUTTON' || e.target.tagName === 'IMG') return;
    dragging = true;
    const bRect = box.getBoundingClientRect();
    offX = e.clientX - bRect.left;
    offY = e.clientY - bRect.top;
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const sRect = stage.getBoundingClientRect();
    const left = Math.max(4, Math.min(sRect.width - box.offsetWidth - 4, e.clientX - sRect.left - offX));
    const top = Math.max(4, Math.min(sRect.height - 60, e.clientY - sRect.top - offY));
    state.hoverBoxPos = { left, top };
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  });
  window.addEventListener('mouseup', () => { dragging = false; });
})();

function syncPanelToggleBtns() {
  const ws = document.querySelector('.workspace');
  if (!ws) return;
  const diceHidden = ws.classList.contains('hide-dice');
  const inspHidden = ws.classList.contains('hide-inspector');
  const btnDice = document.getElementById('toggleDiceBtn');
  const btnInsp = document.getElementById('toggleInspectorBtn');
  const btnFull = document.getElementById('fullMapBtn');
  if (btnDice) {
    btnDice.textContent = diceHidden ? '🎲 Show Dice' : '🎲 Dice';
    btnDice.classList.toggle('primary', diceHidden);
  }
  if (btnInsp) {
    btnInsp.textContent = inspHidden ? '🤖 Show AI' : '🤖 AI';
    btnInsp.classList.toggle('primary', inspHidden);
  }
  if (btnFull) {
    const isFull = diceHidden && inspHidden;
    btnFull.textContent = isFull ? '⊞ Panels' : '🗺 Full Map';
    btnFull.classList.toggle('primary', isFull);
  }
}

document.getElementById('toggleDiceBtn')?.addEventListener('click', () => {
  document.querySelector('.workspace')?.classList.toggle('hide-dice');
  syncPanelToggleBtns();
});
document.getElementById('toggleInspectorBtn')?.addEventListener('click', () => {
  document.querySelector('.workspace')?.classList.toggle('hide-inspector');
  syncPanelToggleBtns();
});
document.getElementById('collapseInspectorBtn')?.addEventListener('click', () => {
  document.querySelector('.workspace')?.classList.add('hide-inspector');
  syncPanelToggleBtns();
});
document.getElementById('fullMapBtn')?.addEventListener('click', () => {
  const ws = document.querySelector('.workspace');
  if (!ws) return;
  const bothHidden = ws.classList.contains('hide-dice') && ws.classList.contains('hide-inspector');
  ws.classList.toggle('hide-dice', !bothHidden);
  ws.classList.toggle('hide-inspector', !bothHidden);
  syncPanelToggleBtns();
});

renderAll();
syncPanelToggleBtns();
