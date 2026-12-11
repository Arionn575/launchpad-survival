// app.js — Launchpad Survival dashboard.
// Data sources (all free tier, no API key):
//   1. data/latest.json + data/snapshots.json — timestamped snapshots collected by
//      scripts/snapshot.mjs from the GeckoTerminal onchain API (the survival history).
//   2. Live: GeckoTerminal onchain new-pools feed + CoinGecko SOL price
//      (both CORS-enabled), cached 5 minutes in localStorage, with snapshot
//      fallback on failure. Note: the CoinGecko main-API onchain endpoints
//      401 without an API key (verified 11 Dec 2026), so the live feed uses
//      GeckoTerminal, CoinGecko's onchain API, which is keyless.
// Every number on screen comes from one of those responses. No mock data.

const CG_ONCHAIN_NEW = "https://api.geckoterminal.com/api/v2/networks/solana/new_pools?page=1";
const CG_SOL_PRICE = "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true";
const CACHE_TTL_MS = 5 * 60 * 1000;
const ALIVE_MIN_LIQUIDITY_USD = 1000;
const PAGE_SIZE = 50;

// DEX id (from the API) -> how we label it. A DEX is a proxy for the launchpad;
// the mapping is shown in the Methodology section and the raw DEX id stays visible.
const LAUNCHPAD_LABEL = {
  "pump-fun": "pump.fun",
  "pumpswap": "pump.fun (PumpSwap)",
  "raydium-launchlab": "Raydium LaunchLab",
  "meteora-dbc": "Meteora DBC",
  "meteora-damm-v2": "Meteora DAMM v2",
  "meteora": "Meteora",
  "boop-fun": "Boop.fun",
  "raydium": "Raydium",
  "raydium-clmm": "Raydium CLMM",
  "orca": "Orca",
  "fluxbeam": "FluxBeam",
  "saros-amm": "Saros",
  "dexlab": "Dexlab",
  "daos-fun": "Daos.fun",
  "virtuals-solana": "Virtuals",
};
// Leaderboard groups pump.fun's two AMMs under one launchpad.
function launchpadGroup(dexId) {
  if (dexId === "pump-fun" || dexId === "pumpswap") return "pump.fun";
  return LAUNCHPAD_LABEL[dexId] || dexId;
}
function launchpadLabel(dexId, dexNames) {
  return LAUNCHPAD_LABEL[dexId] || (dexNames && dexNames[dexId]) || dexId;
}

// --- formatting -------------------------------------------------------------
const fmtUsd = (v, digits = 0) =>
  v == null || isNaN(v) ? "—"
  : "$" + Number(v).toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
const fmtPrice = (v) => {
  if (v == null || isNaN(v)) return "—";
  if (v === 0) return "$0";
  if (v >= 1) return "$" + v.toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (v >= 0.01) return "$" + v.toFixed(4);
  return "$" + Number(v).toPrecision(3);
};
const fmtPct = (v) => (v == null || isNaN(v) ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(1) + "%");
const fmtInt = (v) => (v == null || isNaN(v) ? "—" : Number(v).toLocaleString("en-US"));
function fmtAge(iso, nowMs) {
  if (!iso) return "—";
  const s = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 1000));
  if (s < 60) return s + "s";
  if (s < 3600) return Math.floor(s / 60) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  return Math.floor(s / 86400) + "d";
}
const fmtTime = (iso) => (iso ? new Date(iso).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "—");
const median = (xs) => {
  const a = xs.filter((x) => x != null && !isNaN(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

// --- status ----------------------------------------------------------------
function statusOf(p) {
  if (p.gone) return "GONE";
  if (p.reserve_usd == null) return "DEAD";
  if (p.reserve_usd >= ALIVE_MIN_LIQUIDITY_USD && (p.txns_h24 || 0) > 0) return "ALIVE";
  if (p.first_reserve_usd != null && p.first_reserve_usd >= ALIVE_MIN_LIQUIDITY_USD &&
      p.reserve_usd <= 0.1 * p.first_reserve_usd) return "DRAINED";
  return "DEAD";
}

// --- state -----------------------------------------------------------------
const state = {
  pools: new Map(), // address -> merged pool record
  snapshots: [],
  latest: null,
  dexNames: {},
  liveOk: false,
  shown: PAGE_SIZE,
};

function mergePool(obs, opts = {}) {
  const prev = state.pools.get(obs.address);
  const rec = prev || {
    address: obs.address,
    name: obs.name,
    base_symbol: obs.base_symbol,
    base_address: obs.base_address,
    dex_id: obs.dex_id,
    created_at: obs.created_at,
    first_seen_at: opts.firstSeenAt || obs.created_at || null,
    first_reserve_usd: obs.reserve_usd,
    observations: 0,
  };
  rec.name = obs.name || rec.name;
  rec.base_symbol = obs.base_symbol || rec.base_symbol;
  rec.dex_id = obs.dex_id || rec.dex_id;
  rec.created_at = obs.created_at || rec.created_at;
  rec.price_usd = obs.price_usd;
  rec.reserve_usd = obs.reserve_usd;
  rec.volume_h24 = obs.volume_h24;
  rec.txns_h24 = obs.txns_h24;
  rec.fdv_usd = obs.fdv_usd;
  rec.change_h24 = obs.change_h24;
  rec.last_seen_at = opts.seenAt || new Date().toISOString();
  rec.live = !!opts.live;
  rec.observations += 1;
  if (opts.gone) rec.gone = true;
  state.pools.set(obs.address, rec);
  return rec;
}

// --- data loading ----------------------------------------------------------
async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}
function cacheGet(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const { ts, data } = JSON.parse(raw);
    return Date.now() - ts < CACHE_TTL_MS ? data : null;
  } catch { return null; }
}
function cacheSet(key, data) {
  try { localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data })); } catch { /* private mode */ }
}

async function loadSnapshots() {
  const [latest, store] = await Promise.all([
    fetchJson("data/latest.json"),
    fetchJson("data/snapshots.json"),
  ]);
  state.latest = latest;
  state.snapshots = store.snapshots || [];
  state.dexNames = latest.dex_names || {};
  const goneSet = new Set(latest.gone || []);
  for (const snap of state.snapshots) {
    for (const p of snap.pools || []) {
      const rec = mergePool(p, { firstSeenAt: snap.taken_at, seenAt: snap.taken_at });
      if (goneSet.has(p.address)) rec.gone = true;
    }
  }
}

async function loadLive() {
  const cachedPools = cacheGet("lps_live_pools");
  const cachedSol = cacheGet("lps_sol");
  let pools = cachedPools, sol = cachedSol;
  try {
    if (!pools) {
      const j = await fetchJson(CG_ONCHAIN_NEW);
      pools = (j.data || []).map((p) => {
        const a = p.attributes || {};
        const tx = a.transactions?.h24 || {};
        return {
          address: a.address,
          name: a.name || null,
          base_symbol: (a.name || "").split(" / ")[0] || null,
          base_address: (p.relationships?.base_token?.data?.id || "").replace(/^solana_/, "") || null,
          dex_id: p.relationships?.dex?.data?.id || "unknown",
          created_at: a.pool_created_at || null,
          price_usd: a.base_token_price_usd == null ? null : Number(a.base_token_price_usd),
          reserve_usd: a.reserve_in_usd == null ? null : Number(a.reserve_in_usd),
          volume_h24: a.volume_usd?.h24 == null ? null : Number(a.volume_usd.h24),
          txns_h24: (tx.buys || 0) + (tx.sells || 0),
          fdv_usd: a.fdv_usd == null ? null : Number(a.fdv_usd),
          change_h24: a.price_change_percentage?.h24 == null ? null : Number(a.price_change_percentage.h24),
        };
      });
      cacheSet("lps_live_pools", pools);
    }
    if (!sol) {
      sol = await fetchJson(CG_SOL_PRICE);
      cacheSet("lps_sol", sol);
    }
    state.liveOk = true;
  } catch (e) {
    console.warn("live feed failed, using snapshot data:", e.message);
    state.liveOk = false;
  }
  if (pools) for (const p of pools) mergePool(p, { live: true, seenAt: new Date().toISOString() });
  return sol;
}

// --- rendering -------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const nowMs = () => Date.now();

function renderHeader(sol) {
  const price = sol?.solana?.usd ?? state.latest?.market?.sol?.usd ?? null;
  const chg = sol?.solana?.usd_24h_change ?? state.latest?.market?.sol?.usd_24h_change ?? null;
  $("solPrice").textContent = price == null ? "—" : "$" + price.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const chgEl = $("solChange");
  chgEl.textContent = fmtPct(chg);
  chgEl.className = chg == null ? "muted" : chg >= 0 ? "up" : "down";
  $("lastUpdated").textContent = state.liveOk
    ? "live " + new Date().toISOString().slice(11, 19) + " UTC"
    : "latest snapshot " + fmtTime(state.latest?.taken_at);
  $("trackingSince").textContent = state.latest?.first_snapshot_at
    ? new Date(state.latest.first_snapshot_at).toISOString().slice(0, 10) : "—";
  $("snapshotCount").textContent = String(state.snapshots.length);
  const notice = $("liveNotice");
  if (!state.liveOk) {
    notice.textContent = "Live feed unavailable right now (rate limit or network) — showing the latest committed snapshot from " +
      fmtTime(state.latest?.taken_at) + ". Refresh to retry.";
    notice.classList.remove("hidden");
  } else {
    notice.classList.add("hidden");
  }
}

function allPools() {
  return [...state.pools.values()].map((p) => ({ ...p, status: statusOf(p) }));
}

function renderKpis(pools) {
  const alive = pools.filter((p) => p.status === "ALIVE");
  $("kpiTracked").textContent = fmtInt(pools.length);
  $("kpiAlive").textContent = fmtInt(alive.length);
  $("kpiAlivePct").textContent = pools.length ? Math.round(100 * alive.length / pools.length) + "%" : "—";
  $("kpiMedianLiq").textContent = fmtUsd(median(alive.map((p) => p.reserve_usd)));
  $("kpiLaunchpads").textContent = fmtInt(new Set(pools.map((p) => launchpadGroup(p.dex_id))).size);
}

function renderLaunchpad(pools) {
  const groups = new Map();
  for (const p of pools) {
    const g = launchpadGroup(p.dex_id);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(p);
  }
  const rows = [...groups.entries()].map(([name, ps]) => {
    const alive = ps.filter((p) => p.status === "ALIVE").length;
    return { name, n: ps.length, alive, pct: ps.length ? 100 * alive / ps.length : 0,
      medLiq: median(ps.map((p) => p.reserve_usd)), medVol: median(ps.map((p) => p.volume_h24)) };
  }).sort((a, b) => b.n - a.n);
  $("launchpadTable").querySelector("tbody").innerHTML = rows.map((r) => `<tr>
    <td>${r.name}</td><td class="num">${fmtInt(r.n)}</td><td class="num">${fmtInt(r.alive)}</td>
    <td class="num">${r.pct.toFixed(0)}%</td><td class="num">${fmtUsd(r.medLiq)}</td><td class="num">${fmtUsd(r.medVol)}</td></tr>`).join("");
  drawBarChart("chartLaunchpad", rows.map((r) => r.name), rows.map((r) => +r.pct.toFixed(1)), "Alive %");
}

const AGE_BUCKETS = [
  { label: "< 1h", maxH: 1 }, { label: "1–6h", maxH: 6 }, { label: "6–24h", maxH: 24 },
  { label: "1–7d", maxH: 168 }, { label: "7–30d", maxH: 720 }, { label: "30d+", maxH: Infinity },
];
function renderAge(pools) {
  const now = nowMs();
  const buckets = AGE_BUCKETS.map((b) => ({ ...b, pools: [] }));
  for (const p of pools) {
    if (!p.created_at) continue;
    const ageH = (now - new Date(p.created_at).getTime()) / 3600000;
    const b = buckets.find((x) => ageH < x.maxH);
    if (b) b.pools.push(p);
  }
  $("ageTable").querySelector("tbody").innerHTML = buckets.map((b) => {
    const alive = b.pools.filter((p) => p.status === "ALIVE").length;
    return `<tr><td>${b.label}</td><td class="num">${fmtInt(b.pools.length)}</td><td class="num">${fmtInt(alive)}</td>
      <td class="num">${b.pools.length ? Math.round(100 * alive / b.pools.length) + "%" : "—"}</td></tr>`;
  }).join("");
  $("ageNote").textContent = state.snapshots.length < 2
    ? "Only one snapshot exists so far (tracking started " + (state.latest?.first_snapshot_at || "").slice(0, 10) +
      "). The 1–7d and 7–30d buckets will fill in as daily snapshots accumulate — no curve is invented before its data exists."
    : "Buckets are computed from each pool's launch time and its latest observed status.";
  drawBarChart("chartSurvival", buckets.map((b) => b.label),
    buckets.map((b) => b.pools.length ? +(100 * b.pools.filter((p) => p.status === "ALIVE").length / b.pools.length).toFixed(1) : 0),
    "Alive %");
}

function poolLinks(p) {
  const gt = `https://www.geckoterminal.com/solana/pools/${p.address}`;
  const scan = p.base_address ? `https://solscan.io/token/${p.base_address}` : null;
  return { gt, scan };
}

function renderPools() {
  const q = ($("search").value || "").trim().toLowerCase();
  const lp = $("filterLaunchpad").value;
  const st = $("filterStatus").value;
  let rows = allPools()
    .filter((p) => (!q || (p.name || "").toLowerCase().includes(q) || (p.base_symbol || "").toLowerCase().includes(q) || (p.address || "").toLowerCase().includes(q)))
    .filter((p) => (!lp || launchpadGroup(p.dex_id) === lp))
    .filter((p) => (!st || p.status === st))
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
  const total = rows.length;
  rows = rows.slice(0, state.shown);
  const now = nowMs();
  $("poolsTable").querySelector("tbody").innerHTML = rows.map((p) => {
    const { gt, scan } = poolLinks(p);
    const chg = p.change_h24;
    return `<tr>
      <td><a href="${gt}" target="_blank" rel="noopener">${p.base_symbol || p.name || p.address.slice(0, 8)}</a>${scan ? ` <a href="${scan}" target="_blank" rel="noopener" title="Solscan" class="muted">↗</a>` : ""}<br><span class="muted small">${p.name || ""}</span></td>
      <td>${launchpadLabel(p.dex_id, state.dexNames)}<br><span class="muted small">${p.dex_id}</span></td>
      <td>${fmtAge(p.created_at, now)}</td>
      <td class="num">${fmtPrice(p.price_usd)}</td>
      <td class="num">${fmtUsd(p.reserve_usd)}</td>
      <td class="num">${fmtUsd(p.volume_h24)}</td>
      <td class="num">${fmtInt(p.txns_h24)}</td>
      <td class="num ${chg == null ? "" : chg >= 0 ? "up" : "down"}">${fmtPct(chg)}</td>
      <td><span class="badge ${p.status}">${p.status}</span>${p.live ? "" : ' <span class="muted small" title="From snapshot, not live feed">snap</span>'}</td>
    </tr>`;
  }).join("") || `<tr><td colspan="9" class="muted">No pools match these filters.</td></tr>`;
  $("poolCount").textContent = `Showing ${rows.length} of ${total} pools.`;
  $("moreBtn").classList.toggle("hidden", total <= state.shown);
}

function renderSnapshots() {
  $("snapTable").querySelector("tbody").innerHTML = [...state.snapshots].reverse().map((s) => {
    const alive = (s.pools || []).filter((p) => {
      const r = { ...p, gone: (s.gone || []).includes(p.address), first_reserve_usd: p.reserve_usd };
      return statusOf(r) === "ALIVE";
    }).length;
    return `<tr><td>${fmtTime(s.taken_at)}</td><td class="num">${fmtInt((s.pools || []).length)}</td>
      <td class="num">${fmtInt(alive)}</td><td class="num">${fmtInt((s.gone || []).length)}</td>
      <td class="num">${s.market?.sol?.usd == null ? "—" : "$" + Number(s.market.sol.usd).toFixed(2)}</td></tr>`;
  }).join("");
}

function renderMapTable() {
  const seen = [...new Set(allPools().map((p) => p.dex_id))].sort();
  const extra = Object.keys(LAUNCHPAD_LABEL).filter((d) => !seen.includes(d));
  const rows = [...seen, ...extra].map((d) => `<tr><td><code>${d}</code></td><td>${launchpadLabel(d, state.dexNames)}</td></tr>`);
  $("mapTable").querySelector("tbody").innerHTML = rows.join("");
}

function renderLaunchpadFilter() {
  const groups = [...new Set(allPools().map((p) => launchpadGroup(p.dex_id)))].sort();
  const sel = $("filterLaunchpad");
  sel.innerHTML = `<option value="">All launchpads</option>` + groups.map((g) => `<option>${g}</option>`).join("");
}

// --- charts (progressive enhancement: tables are the source of truth) -------
function drawBarChart(canvasId, labels, values, label) {
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return;
  if (el._chart) el._chart.destroy();
  el._chart = new Chart(el, {
    type: "bar",
    data: { labels, datasets: [{ label, data: values,
      backgroundColor: values.map((v) => v >= 50 ? "rgba(20,241,149,.75)" : v >= 20 ? "rgba(255,178,36,.75)" : "rgba(255,92,122,.75)"),
      borderWidth: 0, borderRadius: 5 }] },
    options: {
      indexAxis: "y",
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.parsed.x}% alive` } } },
      scales: {
        x: { min: 0, max: 100, ticks: { color: "#8b93a7", callback: (v) => v + "%" }, grid: { color: "#232a3a" } },
        y: { ticks: { color: "#e6e9f0" }, grid: { display: false } },
      },
    },
  });
}

// --- boot ------------------------------------------------------------------
async function boot() {
  try {
    await loadSnapshots();
  } catch (e) {
    document.querySelector("main").insertAdjacentHTML("afterbegin",
      `<div class="notice">Could not load the snapshot data (${e.message}). The dashboard needs data/latest.json — run <code>node scripts/snapshot.mjs</code> first.</div>`);
    return;
  }
  const sol = await loadLive();
  const pools = allPools();
  renderHeader(sol);
  renderKpis(pools);
  renderLaunchpad(pools);
  renderAge(pools);
  renderLaunchpadFilter();
  renderPools();
  renderSnapshots();
  renderMapTable();
  $("search").addEventListener("input", () => { state.shown = PAGE_SIZE; renderPools(); });
  $("filterLaunchpad").addEventListener("change", () => { state.shown = PAGE_SIZE; renderPools(); });
  $("filterStatus").addEventListener("change", () => { state.shown = PAGE_SIZE; renderPools(); });
  $("moreBtn").addEventListener("click", () => { state.shown += PAGE_SIZE; renderPools(); });
  $("refreshBtn").addEventListener("click", async () => {
    try { localStorage.removeItem("lps_live_pools"); localStorage.removeItem("lps_sol"); } catch { /* ignore */ }
    const s = await loadLive();
    renderHeader(s); renderKpis(allPools()); renderPools();
  });
}
document.addEventListener("DOMContentLoaded", boot);
