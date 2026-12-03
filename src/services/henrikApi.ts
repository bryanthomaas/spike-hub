import { LRUCache } from 'lru-cache';
import { z } from 'zod';
import type { ValorantRegion } from '../domain/constants.js';
import { ExternalApiError, NotFoundError } from '../domain/errors.js';

const HENRIK_BASE_URL = 'https://api.henrikdev.xyz';

const accountResponseSchema = z.object({
  status: z.number(),
  data: z.object({
    puuid: z.string(),
    region: z.string(),
    account_level: z.number(),
    name: z.string(),
    tag: z.string(),
    card: z
      .object({
        small: z.string().optional(),
        large: z.string().optional(),
      })
      .optional(),
  }),
});

const mmrResponseSchema = z.object({
  status: z.number(),
  data: z.object({
    current_data: z.object({
      currenttier: z.number().nullable().default(0),
      currenttierpatched: z.string().nullable().default('Unranked'),
      ranking_in_tier: z.number().nullable().default(0),
      mmr_change_to_last_game: z.number().nullable().default(0),
      elo: z.number().nullable().default(0),
      images: z
        .object({
          small: z.string().optional(),
          large: z.string().optional(),
        })
        .optional(),
    }),
    highest_rank: z
      .object({
        patched_tier: z.string().nullable().optional(),
        season: z.string().nullable().optional(),
      })
      .optional(),
  }),
});

const matchPlayerSchema = z.object({
  name: z.string(),
  tag: z.string(),
  team: z.string(),
  character: z.string(),
  stats: z.object({
    score: z.number(),
    kills: z.number(),
    deaths: z.number(),
    assists: z.number(),
    headshots: z.number(),
    bodyshots: z.number(),
    legshots: z.number(),
  }),
});

const matchItemSchema = z.object({
  metadata: z.object({
    matchid: z.string(),
    map: z.string(),
    mode: z.string(),
    game_start: z.number(),
    rounds_played: z.number().min(1),
  }),
  players: z.object({
    all_players: z.array(matchPlayerSchema),
  }),
  teams: z.object({
    red: z.object({ has_won: z.boolean(), rounds_won: z.number(), rounds_lost: z.number() }),
    blue: z.object({ has_won: z.boolean(), rounds_won: z.number(), rounds_lost: z.number() }),
  }),
});

const matchesResponseSchema = z.object({
  status: z.number(),
  data: z.array(matchItemSchema),
});

export interface ValorantAccount {
  readonly puuid: string;
  readonly region: string;
  readonly name: string;
  readonly tag: string;
  readonly accountLevel: number;
  readonly cardSmall?: string;
}

export interface ValorantMmr {
  readonly currentTier: number;
  readonly rankName: string;
  readonly rr: number;
  readonly lastChange: number;
  readonly elo: number;
  readonly peakRank: string | null;
  readonly peakSeason: string | null;
  readonly rankIconUrl?: string;
}

export interface ValorantMatchSummary {
  readonly matchId: string;
  readonly map: string;
  readonly mode: string;
  readonly agent: string;
  readonly won: boolean;
  readonly roundsWon: number;
  readonly roundsLost: number;
  readonly kills: number;
  readonly deaths: number;
  readonly assists: number;
  readonly acs: number;
  readonly headshotPct: number;
  readonly playedAtUnix: number;
}

export interface CustomMatchPlayerStat {
  readonly riotId: string;
  readonly agent: string;
  readonly teamColor: 'red' | 'blue';
  readonly kills: number;
  readonly deaths: number;
  readonly assists: number;
  readonly acs: number;
  readonly headshotPct: number;
}

export interface CustomMatchSyncData {
  readonly matchId: string;
  readonly map: string;
  readonly roundsRed: number;
  readonly roundsBlue: number;
  readonly winningColor: 'red' | 'blue';
  readonly players: readonly CustomMatchPlayerStat[];
  readonly mvp: CustomMatchPlayerStat;
  readonly headshotLeader: CustomMatchPlayerStat;
  readonly playedAtUnix: number;
}

export interface ValorantStatsBundle {
  readonly mmr: ValorantMmr;
  readonly recentMatches: readonly ValorantMatchSummary[];
  readonly averageKd: number;
  readonly averageHsPct: number;
  readonly winRatePct: number;
  readonly topAgent: string | null;
}

export interface HenrikApiOptions {
  readonly apiKey: string;
  readonly fetchFn?: typeof fetch;
  readonly statsTtlMs?: number;
  readonly matchTtlMs?: number;
}

export class HenrikApiClient {
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly cache: LRUCache<string, object>;
  private readonly statsTtlMs: number;
  private readonly matchTtlMs: number;

  constructor(options: HenrikApiOptions) {
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetchFn ?? fetch;
    this.statsTtlMs = options.statsTtlMs ?? 5 * 60 * 1000;
    this.matchTtlMs = options.matchTtlMs ?? 15 * 60 * 1000;
    this.cache = new LRUCache<string, object>({ max: 500 });
  }

  private async requestJson<T>(
    cacheKey: string,
    path: string,
    schema: z.ZodType<T>,
    ttlMs: number,
  ): Promise<T> {
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) {
      return cached as T;
    }

    let response: Response;
    try {
      response = await this.fetchFn(`${HENRIK_BASE_URL}${path}`, {
        headers: {
          Authorization: this.apiKey,
          Accept: 'application/json',
        },
      });
    } catch (error) {
      throw new ExternalApiError(
        'Could not reach the Valorant stats API. Please try again shortly.',
        503,
        true,
        error,
      );
    }

    if (response.status === 404) {
      throw new NotFoundError('Valorant player or match data was not found for that Riot ID.');
    }
    if (response.status === 429) {
      throw new ExternalApiError(
        'Valorant stats API rate limit reached. Please wait a minute and try again.',
        429,
        true,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new ExternalApiError(
        'Valorant API authentication failed. Please verify HENRIK_API_KEY.',
        response.status,
        false,
      );
    }
    if (!response.ok) {
      throw new ExternalApiError(
        `Valorant stats API returned an unexpected error (HTTP ${response.status}).`,
        response.status,
        response.status >= 500,
      );
    }

    const rawBody: unknown = await response.json();
    const parsed = schema.safeParse(rawBody);
    if (!parsed.success) {
      throw new ExternalApiError(
        'Received malformed data from the Valorant stats API.',
        502,
        false,
        parsed.error,
      );
    }

    this.cache.set(cacheKey, parsed.data as object, { ttl: ttlMs });
    return parsed.data;
  }

  async getAccount(name: string, tag: string): Promise<ValorantAccount> {
    const encodedName = encodeURIComponent(name);
    const encodedTag = encodeURIComponent(tag);
    const cacheKey = `account:${name.toLowerCase()}#${tag.toLowerCase()}`;
    const res = await this.requestJson(
      cacheKey,
      `/valorant/v1/account/${encodedName}/${encodedTag}`,
      accountResponseSchema,
      this.matchTtlMs,
    );

    return {
      puuid: res.data.puuid,
      region: res.data.region,
      name: res.data.name,
      tag: res.data.tag,
      accountLevel: res.data.account_level,
      cardSmall: res.data.card?.small,
    };
  }

  async getMmr(region: ValorantRegion, name: string, tag: string): Promise<ValorantMmr> {
    const encodedName = encodeURIComponent(name);
    const encodedTag = encodeURIComponent(tag);
    const cacheKey = `mmr:${region}:${name.toLowerCase()}#${tag.toLowerCase()}`;
    const res = await this.requestJson(
      cacheKey,
      `/valorant/v2/mmr/${region}/${encodedName}/${encodedTag}`,
      mmrResponseSchema,
      this.statsTtlMs,
    );

    const cur = res.data.current_data;
    return {
      currentTier: cur.currenttier ?? 0,
      rankName: cur.currenttierpatched ?? 'Unranked',
      rr: cur.ranking_in_tier ?? 0,
      lastChange: cur.mmr_change_to_last_game ?? 0,
      elo: cur.elo ?? 0,
      peakRank: res.data.highest_rank?.patched_tier ?? null,
      peakSeason: res.data.highest_rank?.season ?? null,
      rankIconUrl: cur.images?.small,
    };
  }

  async getRecentMatches(
    region: ValorantRegion,
    name: string,
    tag: string,
    size = 5,
    mode: 'competitive' | 'all' = 'competitive',
  ): Promise<readonly ValorantMatchSummary[]> {
    const encodedName = encodeURIComponent(name);
    const encodedTag = encodeURIComponent(tag);
    const modeQuery = mode === 'competitive' ? '&mode=competitive' : '';
    const cacheKey = `matches:${region}:${mode}:${size}:${name.toLowerCase()}#${tag.toLowerCase()}`;

    const res = await this.requestJson(
      cacheKey,
      `/valorant/v3/matches/${region}/${encodedName}/${encodedTag}?size=${size}${modeQuery}`,
      matchesResponseSchema,
      this.matchTtlMs,
    );

    const targetName = name.toLowerCase();
    const targetTag = tag.toLowerCase();

    const summaries: ValorantMatchSummary[] = [];
    for (const match of res.data) {
      const player = match.players.all_players.find(
        (p) => p.name.toLowerCase() === targetName && p.tag.toLowerCase() === targetTag,
      );
      if (!player) continue;

      const teamKey = player.team.toLowerCase() === 'red' ? 'red' : 'blue';
      const teamResult = match.teams[teamKey];
      const totalShots =
        player.stats.headshots + player.stats.bodyshots + player.stats.legshots;
      const headshotPct =
        totalShots > 0 ? Math.round((player.stats.headshots / totalShots) * 100) : 0;
      const acs = Math.round(player.stats.score / match.metadata.rounds_played);

      summaries.push({
        matchId: match.metadata.matchid,
        map: match.metadata.map,
        mode: match.metadata.mode,
        agent: player.character,
        won: teamResult.has_won,
        roundsWon: teamResult.rounds_won,
        roundsLost: teamResult.rounds_lost,
        kills: player.stats.kills,
        deaths: player.stats.deaths,
        assists: player.stats.assists,
        acs,
        headshotPct,
        playedAtUnix: match.metadata.game_start,
      });
    }

    return summaries;
  }

  async getLatestCustomMatch(
    region: ValorantRegion,
    name: string,
    tag: string,
  ): Promise<CustomMatchSyncData> {
    const encodedName = encodeURIComponent(name);
    const encodedTag = encodeURIComponent(tag);
    const cacheKey = `custom:${region}:${name.toLowerCase()}#${tag.toLowerCase()}`;

    const res = await this.requestJson(
      cacheKey,
      `/valorant/v3/matches/${region}/${encodedName}/${encodedTag}?size=1&mode=custom`,
      matchesResponseSchema,
      60_000, // Short 1-minute cache for freshly completed custom matches
    );

    const match = res.data[0];
    if (!match || match.players.all_players.length === 0) {
      throw new NotFoundError(
        `No recent custom match found for **${name}#${tag}**. Make sure the game has finished.`,
      );
    }

    const players: CustomMatchPlayerStat[] = match.players.all_players.map((p) => {
      const totalShots = p.stats.headshots + p.stats.bodyshots + p.stats.legshots;
      return {
        riotId: `${p.name}#${p.tag}`,
        agent: p.character,
        teamColor: p.team.toLowerCase() === 'red' ? 'red' : 'blue',
        kills: p.stats.kills,
        deaths: p.stats.deaths,
        assists: p.stats.assists,
        acs: Math.round(p.stats.score / match.metadata.rounds_played),
        headshotPct: totalShots > 0 ? Math.round((p.stats.headshots / totalShots) * 100) : 0,
      };
    });

    const sortedByAcs = [...players].sort((a, b) => b.acs - a.acs || b.kills - a.kills);
    const sortedByHs = [...players].sort((a, b) => b.headshotPct - a.headshotPct || b.kills - a.kills);

    return {
      matchId: match.metadata.matchid,
      map: match.metadata.map,
      roundsRed: match.teams.red.rounds_won,
      roundsBlue: match.teams.blue.rounds_won,
      winningColor: match.teams.red.has_won ? 'red' : 'blue',
      players: sortedByAcs,
      mvp: sortedByAcs[0]!,
      headshotLeader: sortedByHs[0]!,
      playedAtUnix: match.metadata.game_start,
    };
  }

  async getPlayerStatsBundle(
    region: ValorantRegion,
    name: string,
    tag: string,
  ): Promise<ValorantStatsBundle> {
    const [mmr, recentMatches] = await Promise.all([
      this.getMmr(region, name, tag),
      this.getRecentMatches(region, name, tag, 5, 'competitive'),
    ]);

    if (recentMatches.length === 0) {
      return {
        mmr,
        recentMatches: [],
        averageKd: 0,
        averageHsPct: 0,
        winRatePct: 0,
        topAgent: null,
      };
    }

    const totalKills = recentMatches.reduce((sum, m) => sum + m.kills, 0);
    const totalDeaths = recentMatches.reduce((sum, m) => sum + m.deaths, 0);
    const totalHs = recentMatches.reduce((sum, m) => sum + m.headshotPct, 0);
    const wins = recentMatches.filter((m) => m.won).length;

    const agentCounts = new Map<string, number>();
    for (const m of recentMatches) {
      agentCounts.set(m.agent, (agentCounts.get(m.agent) ?? 0) + 1);
    }
    let topAgent: string | null = null;
    let maxCount = 0;
    for (const [agent, count] of agentCounts.entries()) {
      if (count > maxCount) {
        maxCount = count;
        topAgent = agent;
      }
    }

    return {
      mmr,
      recentMatches,
      averageKd: Number((totalKills / Math.max(1, totalDeaths)).toFixed(2)),
      averageHsPct: Math.round(totalHs / recentMatches.length),
      winRatePct: Math.round((wins / recentMatches.length) * 100),
      topAgent,
    };
  }
}
