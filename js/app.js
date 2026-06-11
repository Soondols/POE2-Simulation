/* ============================================================
   PoE2 Craft Sim — UI
   ============================================================ */
"use strict";
(function () {
  const E = window.Engine;
  const $ = sel => document.querySelector(sel);

  /* ---------- 상태 ---------- */
  const S = {
    classId: null,
    classData: null,
    item: null,
    mode: "sim",          // "sim" | "learn"
    omen: null,            // null | "sinistral" | "dextral"
    greaterExalt: false,
    whittling: false,
    history: [],           // {label, detail, snapshot}
    poolSide: "prefix",
  };

  /* ---------- 초기화 ---------- */
  function init() {
    const manifest = window.POE2_MANIFEST || [];
    const sel = $("#classSelect");
    sel.innerHTML = manifest.map(m =>
      `<option value="${m.id}">${m.name}${m.sample ? " (샘플)" : ""}</option>`).join("");
    sel.onchange = () => loadClass(sel.value);
    if (manifest.length) loadClass(manifest[0].id);

    $("#baseSelect").onchange = newItem;
    $("#ilvlInput").onchange = () => {
      const v = Math.max(1, Math.min(100, +$("#ilvlInput").value || 1));
      $("#ilvlInput").value = v;
      if (S.item) { S.item.ilvl = v; renderAll(); }
    };
    $("#modeSim").onclick = () => setMode("sim");
    $("#modeLearn").onclick = () => setMode("learn");
    $("#resetBtn").onclick = newItem;
    $("#undoBtn").onclick = undo;
    $("#tabPrefix").onclick = () => { S.poolSide = "prefix"; renderPool(); };
    $("#tabSuffix").onclick = () => { S.poolSide = "suffix"; renderPool(); };

    document.querySelectorAll("[data-omen]").forEach(b => {
      b.onclick = () => {
        const v = b.dataset.omen;
        S.omen = (S.omen === v) ? null : v;
        renderOmens();
      };
    });
    $("#omenGreater").onclick = () => { S.greaterExalt = !S.greaterExalt; renderOmens(); };
    $("#omenWhittle").onclick = () => { S.whittling = !S.whittling; renderOmens(); };
  }

  function loadClass(id) {
    S.classId = id;
    S.classData = window.POE2_DATA[id];
    E.setClassRef(S.classData);
    const bs = $("#baseSelect");
    bs.innerHTML = S.classData.bases.map((b, i) =>
      `<option value="${i}">${b.name} (레벨 ${b.lvl})</option>`).join("");
    bs.value = String(S.classData.bases.length - 1);
    $("#dataNote").textContent = S.classData.note || "";
    newItem();
  }

  function newItem() {
    const bi = +$("#baseSelect").value || 0;
    const ilvl = +$("#ilvlInput").value || 82;
    S.item = E.createItem(S.classData, bi, ilvl);
    S.history = [];
    pushHistory("아이템 생성", `${S.item.base.name} · ilvl ${ilvl}`);
    renderAll();
  }

  function setMode(m) {
    S.mode = m;
    $("#modeSim").classList.toggle("on", m === "sim");
    $("#modeLearn").classList.toggle("on", m === "learn");
    $("#learnPanel").classList.toggle("hidden", m !== "learn");
    renderAll();
  }

  /* ---------- 히스토리 ---------- */
  function pushHistory(label, detail) {
    S.history.push({ label, detail, snapshot: E.deepCopy(S.item) });
    renderHistory();
  }
  function undo() {
    if (S.history.length <= 1) return;
    S.history.pop();
    S.item = E.deepCopy(S.history[S.history.length - 1].snapshot);
    renderAll();
  }
  function restoreTo(idx) {
    S.history = S.history.slice(0, idx + 1);
    S.item = E.deepCopy(S.history[idx].snapshot);
    renderAll();
  }

  /* ---------- 커런시 실행 ---------- */
  const CURRENCIES = [
    { id: "transmute", name: "변환 오브", hint: "일반 → 마법 (속성 1개)", fn: (cd, it) => E.Currency.transmute(cd, it) },
    { id: "augment", name: "증강 오브", hint: "마법 아이템에 속성 1개 추가", fn: (cd, it) => E.Currency.augment(cd, it) },
    { id: "regal", name: "제왕의 오브", hint: "마법 → 희귀 (+속성 1개)", fn: (cd, it) => E.Currency.regal(cd, it, S.omen) },
    { id: "alchemy", name: "연금술 오브", hint: "일반 → 희귀 (속성 4개)", fn: (cd, it) => E.Currency.alchemy(cd, it) },
    { id: "exalt", name: "엑잘티드 오브", hint: "희귀 아이템에 속성 1개 추가", fn: (cd, it) => E.Currency.exalt(cd, it, S.omen, S.greaterExalt) },
    { id: "chaos", name: "카오스 오브", hint: "속성 1개 제거 후 1개 추가", fn: (cd, it) => E.Currency.chaos(cd, it, S.omen, S.whittling) },
    { id: "annul", name: "소멸의 오브", hint: "무작위 속성 1개 제거", fn: (cd, it) => E.Currency.annul(cd, it, S.omen) },
    { id: "divine", name: "신성한 오브", hint: "속성 수치 재굴림", fn: (cd, it) => E.Currency.divine(cd, it) },
    { id: "whetstone", name: "대장장이 숫돌", hint: "퀄리티 +5% (최대 20%)", fn: (cd, it) => E.Currency.whetstone(cd, it) },
    { id: "vaal", name: "바알 오브", hint: "타락 — 결과 무작위 (근사)", fn: (cd, it) => E.Currency.vaal(cd, it) },
  ];

  function applyCurrency(c) {
    if (S.mode === "learn") { showLearn(c); return; }
    const res = c.fn(S.classData, S.item);
    flashItem(res.ok);
    if (!res.ok) { toast(res.msg, true); return; }
    let detail = res.msg;
    if (res.removed && res.removed[0]) detail += ` · 제거: ${res.removed[0].text}`;
    if (res.added) {
      const adds = res.added.filter(Boolean).map(m => `${m.tierLabel ? "[" + m.tierLabel + "] " : ""}${m.text}`);
      if (adds.length) detail += ` · 추가: ${adds.join(" / ")}`;
    }
    pushHistory(c.name + (S.omen ? omenTag() : ""), detail);
    renderAll();
  }
  function omenTag() {
    return S.omen === "sinistral" ? " (좌수)" : S.omen === "dextral" ? " (우수)" : "";
  }

  /* ---------- 학습 모드: 이 커런시를 쓰면? ---------- */
  function showLearn(c) {
    const it = S.item, cd = S.classData;
    const box = $("#learnContent");
    let html = `<div class="learn-title">${c.name} <span class="dim">— ${c.hint}</span></div>`;

    const explain = {
      transmute: () => poolPreview(["prefix", "suffix"], "일반 → 마법으로 변환되며 아래 풀에서 속성 1개가 무작위 부여됩니다."),
      augment: () => poolPreview(openSidesNow(), "비어 있는 쪽에서 속성 1개가 추가됩니다."),
      regal: () => poolPreview(omenSides(), "희귀로 승급하며 아래 풀에서 속성 1개가 추가됩니다."),
      alchemy: () => poolPreview(["prefix", "suffix"], "희귀로 변환되며 아래 풀에서 속성 4개가 부여됩니다 (접두 최대 3, 접미 최대 3)."),
      exalt: () => poolPreview(omenSides(), `빈 슬롯에 속성 ${S.greaterExalt ? 2 : 1}개가 추가됩니다.` + omenNote()),
      chaos: () => `<p>${S.whittling ? "요구 아이템 레벨이 가장 낮은 속성" : "무작위 속성 1개"}이 제거된 뒤, 아래 풀에서 1개가 새로 부여됩니다.</p>` + poolPreview(["prefix", "suffix"], ""),
      annul: () => `<p>현재 속성 ${E.modCount(it)}개 중 ${S.omen ? (S.omen === "sinistral" ? "접두어" : "접미어") + " 쪽에서" : ""} 무작위 1개가 제거됩니다. 각 속성이 제거될 확률은 동일합니다.</p>`,
      divine: () => `<p>현재 부여된 모든 속성의 수치가 같은 티어 범위 안에서 다시 굴려집니다. 티어 자체는 바뀌지 않습니다.</p>`,
      whetstone: () => `<p>퀄리티가 5% 오릅니다 (최대 20%). 무기의 물리 피해가 퀄리티만큼 증가합니다.</p>`,
      vaal: () => vaalPreview(),
      essence: () => "",
    };
    html += (explain[c.id] || (() => ""))();
    box.innerHTML = html;
    $("#learnPanel").classList.remove("hidden");
  }
  function openSidesNow() { return E.openSides(S.item, null); }
  function omenSides() {
    if (S.omen === "sinistral") return ["prefix"];
    if (S.omen === "dextral") return ["suffix"];
    return openSidesNow();
  }
  function omenNote() {
    return S.omen ? ` (오멘: ${S.omen === "sinistral" ? "접두어 한정" : "접미어 한정"})` : "";
  }
  function poolPreview(sides, lead) {
    let html = lead ? `<p>${lead}</p>` : "";
    for (const side of sides) {
      const cands = E.eligibleGroups(S.classData, S.item, side);
      const cap = side === "prefix"
        ? `${S.item.prefixes.length}/${E.MAX_PREFIX}` : `${S.item.suffixes.length}/${E.MAX_SUFFIX}`;
      html += `<div class="learn-side"><span class="${side}">${side === "prefix" ? "접두어" : "접미어"}</span> <span class="dim">슬롯 ${cap} · 후보 ${cands.length}그룹</span></div>`;
      html += `<ul class="learn-list">` + cands.map(c => {
        const best = c.tiers[c.tiers.length - 1];
        return `<li>${c.group.text} <span class="dim">최고 ${E.tierLabelOf(c.group, c.group.tiers.indexOf(best))} · ${best.text}</span></li>`;
      }).join("") + `</ul>`;
    }
    return html;
  }
  function vaalPreview() {
    const list = (S.classData.vaalEnchants || []).map(e => `<li>${e.text}</li>`).join("");
    return `<p>아이템이 <b class="corrupt">타락</b>하며 되돌릴 수 없습니다. 가능한 결과(근사): 변화 없음 / 바알 인챈트 부여 / 속성 1개 추가 / 수치 재굴림.</p>
      <div class="learn-side"><span class="corrupt">부여 가능한 바알 인챈트 (실데이터)</span></div>
      <ul class="learn-list">${list}</ul>`;
  }

  /* ---------- 렌더 ---------- */
  function renderAll() {
    renderItem(); renderCurrencies(); renderEssences(); renderPool(); renderHistory(); renderOmens();
  }

  function rarityClass(r) {
    return r === E.RARITY.RARE ? "rare" : r === E.RARITY.MAGIC ? "magic" : "normal";
  }

  function renderItem() {
    const it = S.item, b = it.base;
    const stats = E.calcWeaponStats(it);
    const rc = rarityClass(it.rarity);
    let html = `<div class="tip ${rc} ${it.corrupted ? "is-corrupt" : ""}">
      <header class="tip-head">
        <div class="tip-name">${it.rarity !== E.RARITY.NORMAL ? fancyName(it) : b.name}</div>
        ${it.rarity === E.RARITY.RARE ? `<div class="tip-base">${b.name}</div>` : ""}
      </header>
      <div class="tip-body">
        <div class="tip-row dim">${S.classData.name} · 아이템 레벨 ${it.ilvl}${it.quality ? ` · 퀄리티 +${it.quality}%` : ""}</div>`;
    if (stats) {
      html += `<div class="tip-stats">
        <div>물리 피해: <b>${stats.phys[0]}–${stats.phys[1]}</b></div>
        ${edpsRows(stats)}
        <div>치명타 확률: ${stats.crit}%</div>
        <div>초당 공격 횟수: ${stats.aps}</div>
        ${b.props && b.props.reload ? `<div>재장전 시간: ${b.props.reload}</div>` : ""}
      </div>
      <div class="tip-dps"><span>pDPS <b>${stats.pdps}</b></span>${stats.edps ? `<span>eDPS <b>${stats.edps}</b></span>` : ""}<span>합계 <b>${stats.dps}</b></span></div>`;
    }
    if (b.implicit) html += `<div class="tip-sep"></div><div class="mod implicit">${b.implicit}</div>`;
    if (it.enchant) html += `<div class="tip-sep"></div><div class="mod enchant">${it.enchant.text}</div>`;
    const mods = [...it.prefixes, ...it.suffixes];
    if (mods.length) {
      html += `<div class="tip-sep"></div>`;
      html += it.prefixes.map(m => modLine(m)).join("");
      html += it.suffixes.map(m => modLine(m)).join("");
    }
    if (it.corrupted) html += `<div class="mod corrupt">타락한 아이템</div>`;
    html += `</div></div>
      <div class="slot-meter">
        <span class="prefix">접두어 ${it.prefixes.length}/${E.MAX_PREFIX}</span>
        <span class="suffix">접미어 ${it.suffixes.length}/${E.MAX_SUFFIX}</span>
      </div>`;
    $("#itemArea").innerHTML = html;
  }
  function edpsRows(stats) {
    const names = { fire: "화염", cold: "냉기", lightning: "번개", chaos: "카오스" };
    let out = "";
    for (const k in names) {
      const [a, b] = stats.ele[k];
      if (a || b) out += `<div class="${k}">${names[k]} 피해: <b>${a}–${b}</b></div>`;
    }
    return out;
  }
  function modLine(m) {
    return `<div class="mod ${m.side}" title="${m.groupId}">
      <span class="tier">${m.tierLabel}</span>${m.text}</div>`;
  }
  const ADJ = ["사나운", "잔혹한", "유배자의", "심판의", "폭풍의", "재앙의", "공허의", "맹세의"];
  const NOUN = ["송곳니", "낙인", "울부짖음", "파멸", "맹공", "응시", "천벌", "메아리"];
  function fancyName(it) {
    if (!it._name) it._name = ADJ[Math.floor(Math.random() * ADJ.length)] + " " + NOUN[Math.floor(Math.random() * NOUN.length)];
    return it.rarity === E.RARITY.MAGIC ? it.base.name + " (마법)" : it._name;
  }

  function renderCurrencies() {
    const grid = $("#currencyGrid");
    grid.innerHTML = CURRENCIES.map(c =>
      `<button class="cur" data-cur="${c.id}"><span class="cur-name">${c.name}</span><span class="cur-hint">${c.hint}</span></button>`
    ).join("");
    grid.querySelectorAll(".cur").forEach(btn => {
      const c = CURRENCIES.find(x => x.id === btn.dataset.cur);
      btn.onclick = () => applyCurrency(c);
    });
  }

  function renderEssences() {
    const list = S.classData.essences || [];
    const box = $("#essenceBox");
    if (!list.length) { box.innerHTML = `<div class="dim">이 분류의 에센스 데이터 없음</div>`; return; }
    const tiers = [["lesser", "하위"], ["normal", "일반"], ["greater", "상위"], ["perfect", "완벽"]];
    box.innerHTML = `
      <select id="essType">${list.map((e, i) => `<option value="${i}">${e.name}</option>`).join("")}</select>
      <select id="essTier">${tiers.map(t => `<option value="${t[0]}">${t[1]}</option>`).join("")}</select>
      <button id="essApply" class="cur small">사용</button>
      <div id="essPreview" class="dim small-note"></div>`;
    const upd = () => {
      const e = list[+$("#essType").value];
      const t = $("#essTier").value;
      const v = e.variants[t];
      $("#essPreview").textContent = v ? v.text : "이 등급은 데이터에 없습니다.";
    };
    $("#essType").onchange = upd; $("#essTier").onchange = upd; upd();
    $("#essApply").onclick = () => {
      const e = list[+$("#essType").value];
      const t = $("#essTier").value;
      const v = e.variants[t];
      if (!v) { toast("이 등급 데이터가 없습니다.", true); return; }
      const ess = { id: e.id + ":" + t, tier: t, side: e.side, text: v.text, calc: e.calc, tags: e.tags, name: (t === "perfect" ? "완벽한 " : t === "greater" ? "상위 " : t === "lesser" ? "하위 " : "") + e.name };
      if (S.mode === "learn") {
        $("#learnContent").innerHTML = `<div class="learn-title">${ess.name}</div>
          <p>${t === "perfect" ? "희귀 아이템에서 무작위 속성 1개를 제거하고 아래 확정 속성을 부여합니다." : "마법 아이템을 희귀로 승급하며 아래 확정 속성을 부여합니다."}</p>
          <ul class="learn-list"><li>${v.text}</li></ul>`;
        $("#learnPanel").classList.remove("hidden");
        return;
      }
      const res = E.Currency.essence(S.classData, S.item, ess);
      flashItem(res.ok);
      if (!res.ok) { toast(res.msg, true); return; }
      pushHistory(ess.name, res.msg + (res.added ? " · " + res.added.map(m => m.text).join(", ") : ""));
      renderAll();
    };
  }

  function renderPool() {
    $("#tabPrefix").classList.toggle("on", S.poolSide === "prefix");
    $("#tabSuffix").classList.toggle("on", S.poolSide === "suffix");
    const pool = S.poolSide === "prefix" ? S.classData.prefixes : S.classData.suffixes;
    const used = new Set(E.allMods(S.item).map(m => m.groupId));
    $("#poolList").innerHTML = pool.map(g => {
      const usable = g.tiers.some(t => t.ilvl <= S.item.ilvl);
      const dis = used.has(g.group) ? "used" : (!usable ? "locked" : "");
      const tiers = g.tiers.slice().reverse().map((t, i) => {
        const lock = t.ilvl > S.item.ilvl ? "locked" : "";
        return `<div class="tier-row ${lock}"><span class="t">T${i + 1}</span><span class="il">ilvl ${t.ilvl}</span><span class="tx">${t.text}</span></div>`;
      }).join("");
      return `<details class="pool-group ${dis}">
        <summary>${g.text}${used.has(g.group) ? ' <span class="badge">부여됨</span>' : ""}${!usable ? ' <span class="badge">ilvl 부족</span>' : ""}</summary>
        <div class="tiers">${tiers}</div>
      </details>`;
    }).join("");
  }

  function renderHistory() {
    $("#historyList").innerHTML = S.history.map((h, i) =>
      `<li class="${i === S.history.length - 1 ? "now" : ""}">
        <button class="step" data-i="${i}">
          <span class="step-n">${i}</span>
          <span class="step-label">${h.label}</span>
          <span class="step-detail">${h.detail || ""}</span>
        </button></li>`).join("");
    document.querySelectorAll("#historyList .step").forEach(b => {
      b.onclick = () => restoreTo(+b.dataset.i);
    });
    const el = $("#historyList");
    el.scrollTop = el.scrollHeight;
  }

  function renderOmens() {
    document.querySelectorAll("[data-omen]").forEach(b =>
      b.classList.toggle("on", S.omen === b.dataset.omen));
    $("#omenGreater").classList.toggle("on", S.greaterExalt);
    $("#omenWhittle").classList.toggle("on", S.whittling);
  }

  /* ---------- 효과 ---------- */
  function flashItem(good) {
    const el = $("#itemArea");
    el.classList.remove("flash-good", "flash-bad");
    void el.offsetWidth;
    el.classList.add(good ? "flash-good" : "flash-bad");
  }
  let toastTimer = null;
  function toast(msg, bad) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = "show" + (bad ? " bad" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.className = "", 2600);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
