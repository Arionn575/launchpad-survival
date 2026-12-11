// snapshot.mjs — daily snapshot collector for the Launchpad Survival dashboard.
// Fetches new Solana pools from GeckoTerminal (free, keyless) and market context
// from CoinGecko (free, keyless), then appends one snapshot to data/snapshots.json
// and rewrites data/latest.json.
//
// Run:  node scripts/snapshot.mjs            (from the repo root)
//        node --run snapshot                  (npm script, same thing)
//
// No API keys are used or needed. Nothing here writes, signs, or spends anything:
// it only reads public market data. Be gentle with the free tiers: a handful of
// calls per run, one retry on HTTP 429, small delays between calls.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = join(ROOT, "data");
const SNAPSHOTS_FILE = join(DATA_DIR, "snapshots.json");
const LATEST_FILE = join(DATA_DIR, "latest.json");

const GT = "https://api.geckoterminal.com/api/v2";
const CG = "https://api.coingecko.com/api/v3";
const NEW_POOL_PAGES = 3; // ~60 newest pools per snapshot
const RECHECK_CHUNK = 30; // GeckoTerminal /pools/multi takes up to 30 addresses
const DELAY_MS = 350;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, tries = 2) {
  for (let attempt = 1; attempt <= tries; attempt++) {
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (res.status === 429 && attempt < tries) {
      const wait = Number(res.headers.get("retry-after") || 30) * 1000;
      console.warn(`429 on ${url}, waiting ${wait}ms and retrying once`);
      await sleep(Math.min(wait, 60000));
      continue;
    }
    if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
    return res.json();
  }
  throw new Error(`GET ${url} failed after ${tries} tries`);
}

// --- normalise one GeckoTerminal pool into the shape the dashboard reads -------
function normalisePool(p) {
  const a = p.attributes || {};
  const rel = p.relationships || {};
  const tx = a.transactions?.h24 || {};
  const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
  return {
    address: a.address,
    name: a.name || null,
    base_symbol: null, // filled from included[] tokens when present
    base_address: rel.base_token?.data?.id?.replace(/^solana_/, "") || null,
    dex_id: rel.dex?.data?.id || "unknown",
    created_at: a.pool_created_at || null,
    price_usd: num(a.base_token_price_usd),
    reserve_usd: num(a.reserve_in_usd),
    volume_h24: num(a.volume_usd?.h24),
    txns_h24: (tx.buys || 0) + (tx.sells || 0),
    fdv_usd: num(a.fdv_usd),
    change_h24: a.price_change_percentage?.h24 == null ? null : Number(a.price_change_percentage.h24),
  };
}

function withSymbols(pools, included = []) {
  const byId = new Map();
  for (const t of included) {
    if (t?.type === "token") byId.set(t.id, t.attributes?.symbol || null);
  }
  for (const p of pools) {
    // Symbol from the pool name ("TOKEN / SOL") is the reliable source; the
    // included[] token list is often empty for new pools.
    const fromName = typeof p.name === "string" ? p.name.split(" / ")[0]?.trim() : null;
    p.base_symbol =
      (p.base_address && byId.get(`solana_${p.base_address}`)) || fromName || null;
  }
  return pools;
}

function dedupeByAddress(pools) {
  const seen = new Set();
  return pools.filter((p) => {
    if (!p.address || seen.has(p.address)) return false;
    seen.add(p.address);
    return true;
  });
}

async function main() {
  mkdirSync(DATA_DIR, { recursive: true });
  const takenAt = new Date().toISOString();
  console.log(`snapshot ${takenAt}`);

  // 1. Newest Solana pools (the launch cohort).
  const fresh = [];
  let includedTokens = [];
  for (let page = 1; page <= NEW_POOL_PAGES; page++) {
    const j = await getJson(`${GT}/networks/solana/new_pools?page=${page}`);
    for (const p of j.data || []) fresh.push(normalisePool(p));
    includedTokens = includedTokens.concat(j.included || []);
    await sleep(DELAY_MS);
  }
  withSymbols(fresh, includedTokens);
  // Pages overlap while new pools are created mid-fetch, so dedupe by address.
  const freshUnique = dedupeByAddress(fresh);
  console.log(`new pools: ${freshUnique.length} (unique, from ${fresh.length} rows)`);

  // 2. DEX registry (id -> display name) so the dashboard never hardcodes names.
  const dexes = await getJson(`${GT}/networks/solana/dexes`);
  const dexNames = {};
  for (const d of dexes.data || []) dexNames[d.id] = d.attributes?.name || d.id;
  await sleep(DELAY_MS);

  // 3. Re-check every pool seen in earlier snapshots that is not in this batch,
  //    so survival is measured, not assumed. Pools the API no longer returns
  //    are recorded as gone (their last observation stays in history).
  let known = [];
  if (existsSync(SNAPSHOTS_FILE)) {
    const prev = JSON.parse(readFileSync(SNAPSHOTS_FILE, "utf8"));
    const seen = new Set();
    for (const s of prev.snapshots || []) for (const p of s.pools || []) seen.add(p.address);
    known = [...seen].filter((a) => a && !freshUnique.some((p) => p.address === a));
  }
  const rechecked = [];
  const gone = [];
  for (let i = 0; i < known.length; i += RECHECK_CHUNK) {
    const chunk = known.slice(i, i + RECHECK_CHUNK);
    const j = await getJson(`${GT}/networks/solana/pools/multi/${chunk.join(",")}`);
    const found = new Set();
    for (const p of j.data || []) {
      rechecked.push(normalisePool(p));
      found.add(p.attributes.address);
    }
    for (const a of chunk) if (!found.has(a)) gone.push(a);
    await sleep(DELAY_MS);
  }
  withSymbols(rechecked, []);
  console.log(`re-checked: ${rechecked.length}, gone: ${gone.length}`);

  // 4. Market context from CoinGecko (free, keyless).
  const market = await getJson(
    `${CG}/simple/price?ids=solana,bitcoin&vs_currencies=usd&include_24hr_change=true&include_market_cap=true&include_24hr_vol=true`,
  );
  console.log(`SOL $${market.solana?.usd} (${market.solana?.usd_24h_change?.toFixed(2)}% 24h)`);

  // 5. Append the snapshot; rewrite latest.json.
  const snapshot = {
    taken_at: takenAt,
    market: { sol: market.solana || null, btc: market.bitcoin || null },
    pools: [...freshUnique, ...rechecked],
    gone,
    dex_names: dexNames,
  };
  let store = { generated_at: takenAt, snapshots: [] };
  if (existsSync(SNAPSHOTS_FILE)) store = JSON.parse(readFileSync(SNAPSHOTS_FILE, "utf8"));
  store.snapshots.push(snapshot);
  store.generated_at = takenAt;
  writeFileSync(SNAPSHOTS_FILE, JSON.stringify(store, null, 2) + "\n");

  const allSeen = new Set();
  for (const s of store.snapshots) for (const p of s.pools || []) allSeen.add(p.address);
  writeFileSync(
    LATEST_FILE,
    JSON.stringify(
      {
        generated_at: takenAt,
        taken_at: takenAt,
        first_snapshot_at: store.snapshots[0]?.taken_at || takenAt,
        snapshots_count: store.snapshots.length,
        pools_tracked_total: allSeen.size,
        market: snapshot.market,
        pools: snapshot.pools,
        gone: snapshot.gone,
        dex_names: dexNames,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`saved: ${SNAPSHOTS_FILE} (${store.snapshots.length} snapshots, ${allSeen.size} pools tracked)`);
  console.log(`saved: ${LATEST_FILE}`);
}

main().catch((err) => {
  console.error("snapshot failed:", err.message);
  process.exit(1);
});
