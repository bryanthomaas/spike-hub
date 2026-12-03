<p align="center">
  <img src="./assets/banner.svg" alt="Spike Hub: Discord bot for 10-man Valorant lobbies, role-aware 5v5 balancing, map vetoes, and live stats" width="100%" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/TypeScript-5.8-161B22?style=flat-square&labelColor=0D1117&color=21262D" alt="TypeScript 5.8" />
  <img src="https://img.shields.io/badge/discord.js-v14-161B22?style=flat-square&labelColor=0D1117&color=21262D" alt="discord.js v14" />
  <img src="https://img.shields.io/badge/PostgreSQL-16-161B22?style=flat-square&labelColor=0D1117&color=21262D" alt="PostgreSQL 16" />
  <img src="https://img.shields.io/badge/Prisma-ORM-161B22?style=flat-square&labelColor=0D1117&color=21262D" alt="Prisma ORM" />
  <img src="https://img.shields.io/badge/Vitest-27%20passing-161B22?style=flat-square&labelColor=0D1117&color=21262D" alt="Vitest 27 passing" />
  <img src="https://img.shields.io/badge/Docker-multi--stage-161B22?style=flat-square&labelColor=0D1117&color=21262D" alt="Docker multi-stage" />
</p>

<p align="center">
  <a href="#match-flow">Match Flow</a> &middot;
  <a href="#role-aware-5v5-balancing">Balancing</a> &middot;
  <a href="#commands">Commands</a> &middot;
  <a href="#design-notes">Design Notes</a> &middot;
  <a href="#running-locally">Local Setup</a> &middot;
  <a href="#testing-and-ci">Tests</a>
</p>

<br />

**Spike Hub** is a Discord bot for running 10-man Valorant custom lobbies and pulling competitive or custom match stats through the [HenrikDev Valorant API](https://api.henrikdev.xyz/dashboard/). Every lobby lives on a single updating Discord message from queue signup through Elo settlement.

<p align="center">
  <img src="./assets/screens.svg" alt="Discord embed previews showing a synced custom match result with Match MVP and a player profile with per-map win rates" width="100%" />
</p>

## Match Flow

```mermaid
stateDiagram-v2
    [*] --> OPEN: /queue create
    OPEN --> READY_CHECK: 10/10 joined (60s timeout)
    READY_CHECK --> OPEN: Decline or timeout (kicks unready)
    READY_CHECK --> MAP_VETO: 10/10 ready (5v5 balanced)
    MAP_VETO --> MAP_VETO: Captain ban or 30s auto-ban
    MAP_VETO --> SIDE_SELECT: 1 map left
    SIDE_SELECT --> IN_PROGRESS: Attack/Defense picked (optional VCs)
    IN_PROGRESS --> COMPLETED: Both captains, 6+ votes, /sync, or /report
    IN_PROGRESS --> CANCELLED: /queue cancel
```

## Role-Aware 5v5 Balancing

Players set a primary and optional secondary role via `/roles` (`Duelist`, `Initiator`, `Controller`, `Sentinel`, or `Flex`; defaults to `Flex`). Instead of a greedy draft, [`src/domain/balancer.ts`](./src/domain/balancer.ts) checks all `C(9, 4) = 126` unique 5v5 splits in under 1ms and minimizes:

```text
score = abs(avgEloA - avgEloB) + rolePenalty(teamA) + rolePenalty(teamB)
```

Role penalties are expressed in Elo-equivalent points so stacked roles are split when ratings are close without creating lopsided lobbies:

| Condition | Penalty | Behavior |
|---|---|---|
| `Flex` player | `0` | Covers any uncovered core role (`Duelist`, `Initiator`, `Controller`, `Sentinel`) with no overlap cost |
| Duplicate primary with flexible secondary | `+20` | Applied when the duplicate player has an uncovered secondary role or secondary `Flex` |
| Duplicate one-trick primary | `+60` | Applied when two players share the same non-`Flex` primary with no fallback role |
| Uncovered core role | `+45` | Applied per core role still missing after counting `Flex` players |

Equal scores tie-break on smallest Elo diff, then smallest captain Elo gap. The highest-Elo player on each team is assigned Captain.

<details>
<summary><strong>Worked example:</strong> how the solver avoids stacking roles</summary>

<br />

Given 10 players where the top two are both `Duelist` one-tricks (`1300`, `1290`), followed by pairs of `Initiator` (`1250`, `1240`), `Controller` (`1200`, `1190`), `Sentinel` (`1150`, `1140`), and `Flex` (`1100`, `1090`):

- A pure Elo sort can pair duplicate primaries together and leave one side missing smokes (`+105` role penalty).
- Spike Hub's 126-split solver assigns one of each core role plus one `Flex` to both teams (`rolePenalty = 0`, `avgEloDiff <= 20`) in under 1ms.

</details>

## Match Mechanics

### Map veto, side selection, and AFK timers

[`src/domain/mapVeto.ts`](./src/domain/mapVeto.ts) runs alternating bans across the 7-map pool (`Abyss`, `Ascent`, `Bind`, `Haven`, `Lotus`, `Pearl`, `Split`). Once 6 maps are banned, the captain who did not make the last ban chooses Attack or Defense.

[`src/services/watchdogService.ts`](./src/services/watchdogService.ts) guards against idle lobbies:
- Ready check expires after 60 seconds, kicking anyone who didn't click Ready and re-opening the queue.
- Each map-veto turn expires after 30 seconds, auto-banning a random remaining map and advancing the turn.
- Timers clear automatically on phase change, cancellation, and `SIGINT`/`SIGTERM`.

### Elo, seasons, custom sync, and atomic settlement

New players start at `1000` Elo, or seed from their Valorant rank when linking a Riot ID before their first in-house game (`Iron 1 = 600` to `Radiant = 1800` in 50-point steps). Match ratings use team averages (`K = 32`, minimum `±1` delta, `100` Elo floor):

```text
expectedA = 1 / (1 + 10 ^ ((avgB - avgA) / 400))
```

In [`src/services/queueService.ts`](./src/services/queueService.ts), match settlement runs inside a single `prisma.$transaction` that re-verifies `status === 'IN_PROGRESS'` before writing, preventing double-scoring on concurrent button clicks. `/sync` fetches the finished Valorant `mode=custom` match from HenrikDev to record exact round scores, Match MVP (highest ACS), and headshot leader before settling.

`/season reset` archives ranked standings into `Season` and `SeasonStanding`, resets W/L to `0`, and soft-compresses ratings toward `1000` (`max(100, round(1000 + 0.5 * (elo - 1000)))`). `/profile` computes per-map win rates across completed games.

### Valorant API client

[`src/services/henrikApi.ts`](./src/services/henrikApi.ts) parses every response with `zod` and caches results in an in-memory `lru-cache` (500 entries max; 5m MMR, 15m account/matches, 1m custom sync) keyed case-insensitively by `name#tag`. HTTP `404`, `429`, `401`/`403`, `5xx`, and schema failures map to typed errors surfaced as ephemeral Discord replies.

## Commands

| Command | Description | Access |
|---|---|---|
| `/link <riot_id> <region>` | Link `Name#TAG` (`na`, `eu`, `ap`, `kr`, `latam`, `br`) and seed starting Elo if unplayed | Everyone |
| `/unlink` | Unlink your Riot ID from this server | Everyone |
| `/roles <primary> [secondary]` | Set preferred Valorant roles (`Duelist`, `Initiator`, `Controller`, `Sentinel`, `Flex`) | Everyone |
| `/stats [user]` | Show competitive rank, RR, peak rank, and last-5 averages (K/D, HS%, win rate, top agent) | Everyone |
| `/match [user]` | Show latest match summary (map, mode, score, agent, K/D/A, ACS, HS%) | Everyone |
| `/queue create` | Open a 10-man lobby with Join/Leave buttons | Everyone |
| `/queue status` | Show the active lobby or match in the current channel | Everyone |
| `/queue sub <out> <in>` | Swap a substitute into an active lobby or match | Mod or Captain |
| `/queue cancel` | Cancel the active lobby/match, clear timers, and delete temporary VCs | Manage Channels |
| `/sync <winner> [player] [match_id]` | Import finished Valorant custom match score and MVP, then settle Elo | Participant or Admin |
| `/leaderboard [page]` | Paginated current-season server Elo rankings | Everyone |
| `/profile [user]` | Show rank, Elo, record, roles, best/worst maps, and last 5 in-house games | Everyone |
| `/season reset [name]` | Archive standings and soft-compress Elo toward `1000` for the next season | Manage Server |
| `/season history [season]` | View archived top-10 leaderboards from past seasons | Everyone |
| `/report <match_id> <winner>` | Force-settle a disputed `IN_PROGRESS` match | Manage Server |
| `/config voice <enabled> [category]` | Toggle opt-in auto-created `Team A` / `Team B` voice channels | Manage Server |

## Design Notes

- **HenrikDev over Riot's official Valorant API:** Riot's official match API requires an approved Production key not issued for personal projects. All HTTP calls live inside `src/services/henrikApi.ts`, so swapping providers touches one file.
- **In-memory LRU and timers over Redis:** A single-process Discord bot doesn't need Redis to cache 5-15 minute API reads or track 30-60s lobby timers. Keeping them in-process limits local infrastructure to Node and PostgreSQL.
- **Pure domain layer (`src/domain/`):** Elo math, 5v5 balancing, map veto/side selection, and map win-rate aggregation have zero `discord.js` or Prisma imports and run under Vitest without database or gateway mocks.
- **Native Discord embeds over rendered PNGs:** Embeds and buttons update in-place without shipping native canvas or font binaries inside Docker.

## Running Locally

Requires Node.js 20+, PostgreSQL 16 (local Docker or hosted Postgres), a Discord bot token and client ID, and a free HenrikDev API key.

> [!NOTE]
> Copy `.env.example` to `.env` before starting. Setting `DISCORD_GUILD_ID` registers slash commands immediately in a single test server; leave it blank for global command registration.

```bash
cp .env.example .env
```

**With Docker Compose (Postgres + Bot):**

```bash
docker compose up --build
```

**With local Node + Docker Postgres:**

```bash
docker compose up -d postgres
npm install
npm run prisma:generate
npm run prisma:push
npm run deploy-commands
npm run dev
```

`GET http://localhost:3000/health` returns JSON readiness for both the Discord gateway and a live `SELECT 1` against PostgreSQL.

## Testing and CI

[`.github/workflows/ci.yml`](./.github/workflows/ci.yml) runs `prisma generate`, `typecheck`, `build`, and `npm test` on pushes and pull requests to `main`. All tests run locally with no database, Discord token, or `.env` file:

```bash
npm test          # 27 unit tests across 5 Vitest suites
npm run typecheck # tsc --noEmit (strict + noUncheckedIndexedAccess)
npm run build     # compile to dist/
```

<details>
<summary><strong>Test suite coverage breakdown</strong></summary>

<br />

| Suite | Covers |
|---|---|
| [`tests/domain/elo.test.ts`](./tests/domain/elo.test.ts) | Expected score math, symmetric deltas, upset scaling, `MIN_ELO` floor, tier seeding, seasonal compression, per-map best/worst stats |
| [`tests/domain/balancer.test.ts`](./tests/domain/balancer.test.ts) | Exact 0-diff splits, extreme outliers, `Flex` coverage, hard vs. secondary role penalties, immutability, input validation |
| [`tests/domain/mapVeto.test.ts`](./tests/domain/mapVeto.test.ts) | 6-ban sequence into `SIDE_SELECT`, VCT side-picker turn, Attack/Defense inversion, turn guards, deterministic timeout auto-ban |
| [`tests/services/henrikApi.test.ts`](./tests/services/henrikApi.test.ts) | Case-insensitive LRU cache hits, stats bundle math, custom match sync (MVP + headshot leader), `404`/`429`/`401`/schema error mapping |
| [`tests/services/watchdogService.test.ts`](./tests/services/watchdogService.test.ts) | Fake-timer tests for Ready Check expiry, veto turn rescheduling, per-match clear, and `clearAll()` shutdown cleanup |

</details>
