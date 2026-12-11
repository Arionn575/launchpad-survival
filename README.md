# Launchpad Survival — which Solana launches keep real liquidity?

A live dashboard that follows every new Solana token launch and shows how many
still have **real liquidity after 1, 7 and 30 days, by launchpad**.

Built for the **CoinGecko API × Superteam Long Tail hackathon** (1–15 Dec 2026),
track: **Analytics, Data & Media**. Submissions close 15 Dec 2026, 23:59 UTC.
Results 22 Dec 2026.

> **The question:** Solana launches a new token pool every few seconds. Almost all
> of them fade within hours. Which launchpads produce tokens that survive — and
> which are mostly noise? This dashboard measures it, live, instead of guessing.

## Live demo

**https://arionn575.github.io/launchpad-survival/** (GitHub Pages — enable in repo Settings → Pages if the link is not live yet; see [Deploy](#deploy))

## Demo video

[`docs/demo.mp4`](docs/demo.mp4) — 75-second silent screen tour of the working dashboard (live data, search/filter, methodology).

![Dashboard](docs/screenshot-dashboard.png)

## What it does

- **Live launches** — newest Solana pools first, merged from the live CoinGecko
  onchain feed and the latest snapshot. Searchable, filterable by launchpad and
  status, with links out to GeckoTerminal and Solscan for every token.
- **Alive rate by launchpad** — share of tracked pools per launchpad still alive
  (liquidity ≥ $1,000 *and* at least one trade in the last 24h).
- **Survival by age** — pools grouped by time since launch; the 7-day and 30-day
  buckets fill in as daily snapshots accumulate.
- **Snapshot history** — one snapshot per day re-checks every pool seen before,
  so survival is *measured over time*, not assumed from a single fetch.
- **Methodology on the page** — definitions, the DEX → launchpad mapping, sources
  and limits are all stated next to the numbers.

Every number comes from a real API response or a timestamped snapshot of one.
**No mock data.** Where data does not exist yet (e.g. 30-day survival on day 1
of tracking), the dashboard shows "—" and says why.

## How CoinGecko API is used

CoinGecko data is the core of the product, not decoration. All free tier, no key.

| Endpoint | Use |
|---|---|
| `GET api.geckoterminal.com/api/v2/networks/solana/new_pools` | Live feed of newest Solana pools in the browser (CORS-enabled, keyless) |
| `GET api.coingecko.com/api/v3/simple/price?ids=solana` | Live SOL price + 24h change (header) |
| `GET api.geckoterminal.com/api/v2/networks/solana/new_pools` | Snapshot collector: newest pools, pages 1–3 |
| `GET api.geckoterminal.com/api/v2/networks/solana/pools/multi/{addresses}` | Snapshot collector: re-check previously seen pools |
| `GET api.geckoterminal.com/api/v2/networks/solana/dexes` | DEX registry (id → display name) |

The CoinGecko main-API onchain endpoints (`api.coingecko.com/api/v3/onchain/…`)
return HTTP 401 without an API key (verified 11 Dec 2026), so the live feed uses
GeckoTerminal — CoinGecko's onchain API — which is keyless.

The page caches live calls for 5 minutes (localStorage) and falls back to the
latest committed snapshot if the live feed fails. Attribution **"Data by
CoinGecko API"** is shown in the header and footer.

## How Solana is used

Solana is the chain being measured, not just a price feed:

- All pool data is **Solana mainnet onchain DEX data** (GeckoTerminal indexes
  Solana DEXes): pool address, creation time, price, reserves, volume, transactions.
- Launchpad is inferred from the pool's DEX (`pump-fun`, `raydium-launchlab`,
  `meteora-dbc`, `boop-fun`, …) — the mapping is documented in Methodology.
- Every token links to its Solscan page and GeckoTerminal pool page.
- **Read-only.** The project never connects a wallet, never signs anything,
  never sends a transaction, never touches funds.

## Definitions

- **ALIVE** — reserve (liquidity) ≥ $1,000 **and** ≥ 1 transaction in the last 24h.
- **DRAINED** — liquidity fell ≥ 90% from the first snapshot that saw the pool.
- **DEAD** — below the alive bar for any other reason.
- **GONE** — the pool address no longer returns data from the API.

## Run it

Requires Node.js ≥ 18 for the snapshot script only; the dashboard itself is
static HTML/CSS/JS.

```bash
git clone https://github.com/Arionn575/launchpad-survival.git
cd launchpad-survival

# 1. Collect a snapshot (real data, ~5 free-tier API calls)
node scripts/snapshot.mjs

# 2. Serve the folder over HTTP (file:// will not load the JSON data)
python3 -m http.server 8000
# open http://localhost:8000
```

Re-run `node scripts/snapshot.mjs` daily — each run appends one snapshot to
`data/snapshots.json` and rewrites `data/latest.json`. That is how the 7-day
and 30-day survival curves are built. Tracking started 11 Dec 2026.

## Deploy

GitHub Pages (static, no build step):

1. Push to GitHub, then repo **Settings → Pages → Build and deployment →
   Deploy from a branch → `main`, `/ (root)` → Save.**
2. The site is live at `https://arionn575.github.io/launchpad-survival/`.

## Project structure

```
index.html            dashboard shell
styles.css            dark theme
app.js                fetch / merge / render / charts (Chart.js vendored in vendor/, MIT)
vendor/
  chart.umd.min.js    Chart.js v4.4.1, vendored so charts render with no CDN dependency
data/
  latest.json         most recent snapshot (generated)
  snapshots.json      append-only snapshot history (generated)
scripts/
  snapshot.mjs        daily collector: GeckoTerminal + CoinGecko, no keys
docs/
  screenshot-*.png    README screenshots
```

## Limitations (honest)

- **Launchpad is inferred from DEX**, a proxy, not a verified issuer registry.
- The new-pools feed moves fast (a new pool every few seconds); each snapshot
  captures a time-slice cohort of ~40 unique pools.
- 7-day / 30-day survival requires 7 / 30 days of snapshots — tracking started
  11 Dec 2026, so those columns populate over time.
- Free-tier rate limits: the page caches live calls 5 minutes and degrades to
  snapshot data on failure.
- "Alive" measures onchain activity, not intent — wash trading is not detected.

## Hackathon

- **Event:** Long Tail — CoinGecko API × Superteam (Superteam Earn)
- **Track:** Analytics, Data & Media — *"is the insight original and accurate,
  and would people share it?"*
- **Built:** 11–15 Dec 2026, during the hackathon window. New project, no prior work.
- **Prizes (track):** 1st $3,000 / 2nd $2,000 / 3rd $1,250 USDC.
- **Submission:** Superteam Earn, by 15 Dec 2026 23:59 UTC.

## License

MIT — see [LICENSE](LICENSE).
