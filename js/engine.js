/* ============================================================
   PoE2 Craft Sim — 제작 규칙 엔진
   데이터(window.POE2_DATA)와 무관하게 동작하는 순수 로직.
   ============================================================ */
"use strict";

const RARITY = { NORMAL: "일반", MAGIC: "마법", RARE: "희귀" };
const MAX_PREFIX = 3;
const MAX_SUFFIX = 3;

/* ---------- 유틸 ---------- */
function rngInt(lo, hi) { return Math.floor(Math.random() * (hi - lo + 1)) + lo; }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function deepCopy(o) { return JSON.parse(JSON.stringify(o)); }

/* 범위 패턴 "(a—b)" 를 굴린 값으로 치환 */
const RANGE_RE = /\((\d+)—(\d+)\)/g;

function rollTierValues(tier) {
  const vals = [];
  tier.text.replace(RANGE_RE, (_, a, b) => { vals.push(rngInt(+a, +b)); return _; });
  return vals;
}
function maxTierValues(tier) {
  const vals = [];
  tier.text.replace(RANGE_RE, (_, a, b) => { vals.push(+b); return _; });
  return vals;
}
function renderModText(tier, values) {
  let i = 0;
  return tier.text.replace(RANGE_RE, () => String(values[i++]));
}

/* ---------- 아이템 ---------- */
function createItem(classData, baseIndex, ilvl) {
  return {
    classId: classData.id,
    base: deepCopy(classData.bases[baseIndex]),
    ilvl: ilvl,
    rarity: RARITY.NORMAL,
    quality: 0,
    corrupted: false,
    prefixes: [],   // {groupId, side, tierIdx, values, text, tierLabel}
    suffixes: [],
    enchant: null,  // 바알 인챈트 {text, values}
  };
}

function allMods(item) { return item.prefixes.concat(item.suffixes); }
function modCount(item) { return item.prefixes.length + item.suffixes.length; }
function usedGroups(item) { return new Set(allMods(item).map(m => m.groupId)); }

/* ---------- 모드 풀 조회 ---------- */
/* side: "prefix"|"suffix". 현재 아이템 기준으로 부여 가능한 그룹 목록 */
function eligibleGroups(classData, item, side) {
  const pool = side === "prefix" ? classData.prefixes : classData.suffixes;
  const used = usedGroups(item);
  const out = [];
  for (const g of pool) {
    if (used.has(g.group)) continue;
    const tiers = g.tiers.filter(t => t.ilvl <= item.ilvl);
    if (tiers.length === 0) continue;
    out.push({ group: g, tiers });
  }
  return out;
}

/* 빈 슬롯이 있는 사이드 목록 (희귀도·오멘 제한 반영) */
function sideCap(item) { return item.rarity === RARITY.MAGIC ? 1 : MAX_PREFIX; }
function openSides(item, omen) {
  const cap = sideCap(item);
  const sides = [];
  if (item.prefixes.length < cap && omen !== "dextral") sides.push("prefix");
  if (item.suffixes.length < cap && omen !== "sinistral") sides.push("suffix");
  return sides;
}

/* ---------- 모드 굴림 ---------- */
/* 균등 분포 근사: 그룹 균등 선택 → ilvl 충족 티어 균등 선택 */
function rollOneMod(classData, item, sideFilter) {
  const sides = (sideFilter ? [sideFilter] : openSides(item, null))
    .filter(s => eligibleGroups(classData, item, s).length > 0);
  if (sides.length === 0) return null;
  const side = pick(sides);
  const cands = eligibleGroups(classData, item, side);
  const c = pick(cands);
  const tierIdx = c.group.tiers.indexOf(pick(c.tiers));
  return makeModInstance(c.group, side, tierIdx);
}

function makeModInstance(group, side, tierIdx, perfect) {
  const tier = group.tiers[tierIdx];
  const values = perfect ? maxTierValues(tier) : rollTierValues(tier);
  return {
    groupId: group.group,
    side,
    tierIdx,
    tierLabel: tierLabelOf(group, tierIdx),
    calc: group.calc || null,
    values,
    text: renderModText(tier, values),
    tags: group.tags || [],
  };
}

/* 티어 라벨: 최고 ilvl 티어가 T1 */
function tierLabelOf(group, tierIdx) {
  return "T" + (group.tiers.length - tierIdx);
}

function addMod(item, mod) {
  (mod.side === "prefix" ? item.prefixes : item.suffixes).push(mod);
}
function removeRandomMod(item, omen) {
  let pool;
  if (omen === "sinistral") pool = item.prefixes.map((m, i) => ({ side: "prefix", i }));
  else if (omen === "dextral") pool = item.suffixes.map((m, i) => ({ side: "suffix", i }));
  else pool = item.prefixes.map((m, i) => ({ side: "prefix", i }))
              .concat(item.suffixes.map((m, i) => ({ side: "suffix", i })));
  if (pool.length === 0) return null;
  const t = pick(pool);
  const arr = t.side === "prefix" ? item.prefixes : item.suffixes;
  return arr.splice(t.i, 1)[0];
}
/* 깎아내기의 오멘: 요구 ilvl이 가장 낮은 모드 제거 */
function removeLowestMod(item) {
  const mods = allMods(item);
  if (mods.length === 0) return null;
  let lowest = mods[0], lowIlvl = Infinity;
  for (const m of mods) {
    const g = findGroup(m);
    const il = g ? g.tiers[m.tierIdx].ilvl : 0;
    if (il < lowIlvl) { lowIlvl = il; lowest = m; }
  }
  const arr = lowest.side === "prefix" ? item.prefixes : item.suffixes;
  arr.splice(arr.indexOf(lowest), 1);
  return lowest;
}
let _classDataRef = null;
function setClassRef(cd) { _classDataRef = cd; }
function findGroup(mod) {
  if (!_classDataRef) return null;
  const pool = mod.side === "prefix" ? _classDataRef.prefixes : _classDataRef.suffixes;
  return pool.find(g => g.group === mod.groupId) || null;
}

/* ---------- 커런시 ---------- */
/* 각 함수는 {ok, msg, removed?, added?} 반환. 실패 시 ok:false */
const Currency = {
  transmute(cd, item) {
    if (item.corrupted) return fail("타락한 아이템에는 사용할 수 없습니다.");
    if (item.rarity !== RARITY.NORMAL) return fail("일반 아이템에만 사용할 수 있습니다.");
    item.rarity = RARITY.MAGIC;
    const mod = rollOneMod(cd, item);
    if (mod) addMod(item, mod);
    return ok(`마법 아이템으로 변환`, { added: [mod] });
  },
  augment(cd, item) {
    if (item.corrupted) return fail("타락한 아이템에는 사용할 수 없습니다.");
    if (item.rarity !== RARITY.MAGIC) return fail("마법 아이템에만 사용할 수 있습니다.");
    if (modCount(item) >= 2) return fail("마법 아이템은 속성을 2개까지만 가질 수 있습니다.");
    const mod = rollOneMod(cd, item);
    if (!mod) return fail("부여 가능한 속성이 없습니다.");
    addMod(item, mod);
    return ok(`속성 1개 추가`, { added: [mod] });
  },
  regal(cd, item, omen) {
    if (item.corrupted) return fail("타락한 아이템에는 사용할 수 없습니다.");
    if (item.rarity !== RARITY.MAGIC) return fail("마법 아이템에만 사용할 수 있습니다.");
    item.rarity = RARITY.RARE;
    const mod = rollOneMod(cd, item, sideFromOmen(item, omen));
    if (mod) addMod(item, mod);
    return ok(`희귀 아이템으로 승급`, { added: [mod] });
  },
  alchemy(cd, item) {
    if (item.corrupted) return fail("타락한 아이템에는 사용할 수 없습니다.");
    if (item.rarity !== RARITY.NORMAL) return fail("일반 아이템에만 사용할 수 있습니다.");
    item.rarity = RARITY.RARE;
    const added = [];
    for (let i = 0; i < 4; i++) {
      const mod = rollOneMod(cd, item);
      if (!mod) break;
      addMod(item, mod); added.push(mod);
    }
    return ok(`희귀 아이템으로 변환 (속성 ${added.length}개)`, { added });
  },
  exalt(cd, item, omen, greater) {
    if (item.corrupted) return fail("타락한 아이템에는 사용할 수 없습니다.");
    if (item.rarity !== RARITY.RARE) return fail("희귀 아이템에만 사용할 수 있습니다.");
    const n = greater ? 2 : 1;
    const added = [];
    for (let i = 0; i < n; i++) {
      const mod = rollOneMod(cd, item, sideFromOmen(item, omen));
      if (!mod) break;
      addMod(item, mod); added.push(mod);
    }
    if (added.length === 0) return fail("빈 속성 슬롯이 없거나 부여 가능한 속성이 없습니다.");
    return ok(`속성 ${added.length}개 추가`, { added });
  },
  chaos(cd, item, omen, whittling) {
    if (item.corrupted) return fail("타락한 아이템에는 사용할 수 없습니다.");
    if (item.rarity !== RARITY.RARE) return fail("희귀 아이템에만 사용할 수 있습니다.");
    if (modCount(item) === 0) return fail("제거할 속성이 없습니다.");
    const removed = whittling ? removeLowestMod(item) : removeRandomMod(item, omen);
    const mod = rollOneMod(cd, item);
    if (mod) addMod(item, mod);
    return ok(`속성 교체`, { removed: [removed], added: [mod] });
  },
  annul(cd, item, omen) {
    if (item.corrupted) return fail("타락한 아이템에는 사용할 수 없습니다.");
    if (item.rarity !== RARITY.RARE && item.rarity !== RARITY.MAGIC)
      return fail("마법/희귀 아이템에만 사용할 수 있습니다.");
    const removed = removeRandomMod(item, omen);
    if (!removed) return fail("제거할 속성이 없습니다.");
    return ok(`속성 1개 제거`, { removed: [removed] });
  },
  divine(cd, item) {
    if (item.corrupted) return fail("타락한 아이템에는 사용할 수 없습니다.");
    const mods = allMods(item);
    if (mods.length === 0) return fail("재굴림할 속성이 없습니다.");
    for (const m of mods) {
      const g = findGroup(m);
      if (!g) continue;
      const tier = g.tiers[m.tierIdx];
      m.values = rollTierValues(tier);
      m.text = renderModText(tier, m.values);
    }
    return ok(`속성 수치 재굴림 (${mods.length}개)`);
  },
  whetstone(cd, item) {
    if (item.corrupted) return fail("타락한 아이템에는 사용할 수 없습니다.");
    if (item.quality >= 20) return fail("퀄리티가 이미 최대입니다.");
    item.quality = Math.min(20, item.quality + 5);
    return ok(`퀄리티 +5% → ${item.quality}%`);
  },
  vaal(cd, item) {
    if (item.corrupted) return fail("이미 타락한 아이템입니다.");
    item.corrupted = true;
    const roll = Math.random();
    if (roll < 0.25) return ok("타락 — 변화 없음");
    if (roll < 0.5 && cd.vaalEnchants && cd.vaalEnchants.length) {
      const e = pick(cd.vaalEnchants);
      const values = [];
      const text = e.text.replace(RANGE_RE, (_, a, b) => { const v = rngInt(+a, +b); values.push(v); return String(v); });
      item.enchant = { text, source: "바알" };
      return ok("타락 — 바알 인챈트 부여", { added: [{ text, side: "enchant" }] });
    }
    if (roll < 0.75) {
      if (item.rarity === RARITY.RARE && modCount(item) < 6) {
        const mod = rollOneMod(cd, item);
        if (mod) { addMod(item, mod); return ok("타락 — 속성 1개 추가", { added: [mod] }); }
      }
      return ok("타락 — 변화 없음");
    }
    // 수치 재굴림
    const mods = allMods(item);
    for (const m of mods) {
      const g = findGroup(m); if (!g) continue;
      const tier = g.tiers[m.tierIdx];
      m.values = rollTierValues(tier);
      m.text = renderModText(tier, m.values);
    }
    return ok("타락 — 속성 수치 재굴림");
  },
  essence(cd, item, ess) {
    if (item.corrupted) return fail("타락한 아이템에는 사용할 수 없습니다.");
    if (ess.tier === "perfect") {
      if (item.rarity !== RARITY.RARE) return fail("완벽한 에센스는 희귀 아이템에만 사용할 수 있습니다.");
      // 확정 속성이 들어갈 사이드가 가득 찼다면 그 사이드에서 제거해 자리를 확보
      const sideFull = ess.side === "prefix"
        ? item.prefixes.length >= MAX_PREFIX
        : item.suffixes.length >= MAX_SUFFIX;
      const removed = removeRandomMod(item, sideFull ? (ess.side === "prefix" ? "sinistral" : "dextral") : null);
      const mod = essenceMod(ess);
      addMod(item, mod);
      return ok(`완벽한 에센스 — 속성 교체`, { removed: removed ? [removed] : [], added: [mod] });
    }
    if (item.rarity !== RARITY.MAGIC) return fail("에센스는 마법 아이템에만 사용할 수 있습니다.");
    item.rarity = RARITY.RARE;
    const mod = essenceMod(ess);
    addMod(item, mod);
    return ok(`에센스 — 희귀 승급 + 확정 속성`, { added: [mod] });
  },
};

function essenceMod(ess) {
  const values = [];
  const text = ess.text.replace(RANGE_RE, (_, a, b) => { const v = rngInt(+a, +b); values.push(v); return String(v); });
  return {
    groupId: "essence:" + ess.id, side: ess.side, tierIdx: 0, tierLabel: "에센스",
    calc: ess.calc || null, values, text, tags: ess.tags || [], essence: true,
  };
}

function sideFromOmen(item, omen) {
  if (omen === "sinistral") return item.prefixes.length < MAX_PREFIX ? "prefix" : null;
  if (omen === "dextral") return item.suffixes.length < MAX_SUFFIX ? "suffix" : null;
  return null;
}
function ok(msg, extra) { return Object.assign({ ok: true, msg }, extra || {}); }
function fail(msg) { return { ok: false, msg }; }

/* ---------- 무기 DPS 계산 (로컬 모드 기준) ---------- */
function parseRange(s) {
  const m = String(s || "").match(/(\d+)\s*-\s*(\d+)/);
  return m ? [+m[1], +m[2]] : null;
}
function calcWeaponStats(item) {
  const p = item.base.props || {};
  const physBase = parseRange(p.phys);
  if (!physBase) return null;
  let [pMin, pMax] = physBase;
  let incPhys = 0, incAspd = 0, flatP = [0, 0];
  const ele = { fire: [0, 0], cold: [0, 0], lightning: [0, 0], chaos: [0, 0] };
  let critBase = parseFloat(p.crit) || 5;

  for (const m of allMods(item)) {
    switch (m.calc) {
      case "inc_phys": incPhys += m.values[0]; break;
      case "inc_phys_acc": incPhys += m.values[0]; break;
      case "flat_phys": flatP[0] += m.values[0]; flatP[1] += m.values[1]; break;
      case "flat_fire": ele.fire[0] += m.values[0]; ele.fire[1] += m.values[1]; break;
      case "flat_cold": ele.cold[0] += m.values[0]; ele.cold[1] += m.values[1]; break;
      case "flat_lightning": ele.lightning[0] += m.values[0]; ele.lightning[1] += m.values[1]; break;
      case "flat_chaos": ele.chaos[0] += m.values[0]; ele.chaos[1] += m.values[1]; break;
      case "inc_aspd": incAspd += m.values[0]; break;
      case "extra_phys_pct": incPhys += 0; break; // 표시만
      default: break;
    }
  }
  const physMult = 1 + (incPhys + item.quality) / 100;
  const fMin = (pMin + flatP[0]) * physMult, fMax = (pMax + flatP[1]) * physMult;
  const aps = (p.aps || 1) * (1 + incAspd / 100);
  const pdps = (fMin + fMax) / 2 * aps;
  let edps = 0;
  for (const k of ["fire", "cold", "lightning", "chaos"])
    edps += (ele[k][0] + ele[k][1]) / 2 * aps;
  return {
    phys: [Math.round(fMin), Math.round(fMax)],
    aps: +aps.toFixed(2),
    crit: critBase,
    pdps: +pdps.toFixed(1),
    edps: +edps.toFixed(1),
    dps: +(pdps + edps).toFixed(1),
    ele,
  };
}

window.Engine = {
  RARITY, MAX_PREFIX, MAX_SUFFIX,
  createItem, allMods, modCount, eligibleGroups, openSides,
  rollOneMod, makeModInstance, addMod, tierLabelOf,
  Currency, calcWeaponStats, setClassRef, deepCopy,
};
