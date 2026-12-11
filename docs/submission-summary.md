# Superteam Earn submission — Launchpad Survival (paste-ready)

> Fill in the repo + live links after the repo is public and GitHub Pages is on.
> Everything else below is final.

## Project name

Launchpad Survival — which Solana launches keep real liquidity?

## Track

Analytics, Data & Media — Long Tail: CoinGecko API × Superteam hackathon.

## Problem

Solana launches a new token pool every few seconds. Almost all of them fade
within hours — but nobody measures, by launchpad, how many survive. Traders
and researchers guess; this dashboard measures it live.

## What it does

A static dashboard (GitHub Pages, no backend) that follows every new Solana
pool from launch and scores whether it is still alive — real liquidity and
real trades — after 1, 7 and 30 days, by launchpad:

- **Live launches** — newest Solana pools first, merged from the live
  GeckoTerminal feed and the latest snapshot. Searchable, filterable by
  launchpad and status, with GeckoTerminal + Solscan links per token.
- **Alive rate by launchpad** — share of tracked pools still alive per
  launchpad (ALIVE = liquidity ≥ $1,000 and ≥ 1 trade in the last 24h).
- **Survival by age** — alive share by time since launch; the 7-day and
  30-day buckets fill in as daily snapshots accumulate (shown as "—" until
  the data exists — no curve is invented).
- **Snapshot history** — one snapshot per day re-checks every pool seen
  before, so survival is measured over time.
- **Methodology on the page** — definitions, DEX → launchpad mapping, sources
  and limits, next to the numbers.

First snapshot (11 Dec 2026, 13:39 WITA): 40 pools tracked, 23 alive (58%);
pump.fun 57 launches / 61% alive; median liquidity of alive pools $1,369.

## How CoinGecko API is used (core, not decoration)

- `GET api.geckoterminal.com/api/v2/networks/solana/new_pools` — live feed in
  the browser + snapshot collector (keyless, CORS-enabled).
- `GET api.geckoterminal.com/api/v2/networks/solana/pools/multi/{addresses}` —
  re-check previously seen pools each snapshot.
- `GET api.geckoterminal.com/api/v2/networks/solana/dexes` — DEX registry.
- `GET api.coingecko.com/api/v3/simple/price?ids=solana` — live SOL price.
- All free tier, **no API key**. Attribution "Data by CoinGecko API" on every
  screen. Note: the CoinGecko main-API onchain endpoints 401 without a key
  (verified 11 Dec 2026), so the live feed uses GeckoTerminal, CoinGecko's
  onchain API.

## How Solana is used

All pool data is Solana mainnet onchain DEX data: pool address, creation time,
price, reserves, volume, transactions. Launchpad is inferred from the pool's
DEX (pump-fun, raydium-launchlab, meteora-dbc, boop-fun, …) with the mapping
documented in Methodology. Every token links to Solscan + GeckoTerminal.
Read-only: no wallet, no signing, no transactions, no funds.

## Links

- Live demo: https://arionn575.github.io/launchpad-survival/
- Repo: https://github.com/Arionn575/launchpad-survival
- Demo video (75s): see `docs/demo.mp4` in the repo.

## How to run (judges)

```bash
git clone https://github.com/Arionn575/launchpad-survival.git
cd launchpad-survival
node scripts/snapshot.mjs        # collect a snapshot (real data, ~5 free calls)
python3 -m http.server 8000      # open http://localhost:8000
```

Or just open the live demo link — it works with no setup. Daily snapshots:
re-run `node scripts/snapshot.mjs` (append-only `data/snapshots.json`).

## Notes for judges

- Built 11–15 Dec 2026, during the hackathon window. New project.
- No mock data. Where data does not exist yet (30-day survival on day 1),
  the dashboard shows "—" and explains why.
- Free-only build: no paid APIs, keys, wallets, or transactions.
