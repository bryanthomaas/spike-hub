import {
  DEFAULT_ELO,
  ELO_K_FACTOR,
  MIN_ELO,
  SEASON_COMPRESSION_FACTOR,
  type RatedPlayer,
  type TeamSide,
} from './constants.js';
import { ValidationError } from './errors.js';

export interface EloUpdate {
  readonly playerId: string;
  readonly discordId: string;
  readonly eloBefore: number;
  readonly eloDelta: number;
  readonly eloAfter: number;
  readonly won: boolean;
}

export interface MapResultEntry {
  readonly map: string;
  readonly won: boolean;
}

export interface MapWinRateStat {
  readonly map: string;
  readonly wins: number;
  readonly losses: number;
  readonly games: number;
  readonly winRatePct: number;
}

export interface PlayerMapStatsSummary {
  readonly stats: readonly MapWinRateStat[];
  readonly bestMap: MapWinRateStat | null;
  readonly worstMap: MapWinRateStat | null;
}

export function calculateExpectedScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

export function calculateAverageElo(players: readonly RatedPlayer[]): number {
  if (players.length === 0) {
    throw new ValidationError('Cannot compute average Elo of an empty team.');
  }
  const total = players.reduce((sum, p) => sum + p.elo, 0);
  return total / players.length;
}

/**
 * Computes symmetric Elo updates for a 5v5 (or equal-sized) team match.
 * Each team's expected win probability is derived from team average Elo.
 */
export function calculateMatchEloUpdates(
  teamA: readonly RatedPlayer[],
  teamB: readonly RatedPlayer[],
  winner: TeamSide,
  kFactor: number = ELO_K_FACTOR,
): readonly EloUpdate[] {
  if (teamA.length === 0 || teamB.length === 0) {
    throw new ValidationError('Both teams must have at least one player.');
  }
  if (kFactor <= 0) {
    throw new ValidationError('K-factor must be positive.');
  }

  const avgA = calculateAverageElo(teamA);
  const avgB = calculateAverageElo(teamB);
  const expectedA = calculateExpectedScore(avgA, avgB);
  const actualA = winner === 'A' ? 1 : 0;

  const rawDeltaA = Math.round(kFactor * (actualA - expectedA));
  const deltaA = winner === 'A' ? Math.max(1, rawDeltaA) : Math.min(-1, rawDeltaA);
  const deltaB = -deltaA;

  const mapPlayer = (player: RatedPlayer, delta: number, won: boolean): EloUpdate => {
    const eloAfter = Math.max(MIN_ELO, player.elo + delta);
    return {
      playerId: player.playerId,
      discordId: player.discordId,
      eloBefore: player.elo,
      eloDelta: eloAfter - player.elo,
      eloAfter,
      won,
    };
  };

  return [
    ...teamA.map((p) => mapPlayer(p, deltaA, winner === 'A')),
    ...teamB.map((p) => mapPlayer(p, deltaB, winner === 'B')),
  ];
}

/**
 * Seeds a new in-house player's initial server Elo from their Valorant competitive tier ID
 * (HenrikDev tier IDs: 3=Iron 1 ... 12=Gold 1 ... 27=Radiant; 0-2=Unranked).
 */
export function seedEloFromValorantTier(competitiveTier: number): number {
  if (!Number.isFinite(competitiveTier) || competitiveTier < 3) {
    return DEFAULT_ELO;
  }
  const clamped = Math.min(27, Math.floor(competitiveTier));
  return 600 + (clamped - 3) * 50;
}

/**
 * Soft-compresses Elo toward the baseline rating between seasons:
 * R_new = baseline + factor * (R_old - baseline), clamped at MIN_ELO.
 */
export function compressSeasonalElo(
  currentElo: number,
  baseline: number = DEFAULT_ELO,
  factor: number = SEASON_COMPRESSION_FACTOR,
): number {
  if (factor < 0 || factor > 1) {
    throw new ValidationError('Season compression factor must be between 0 and 1.');
  }
  return Math.max(MIN_ELO, Math.round(baseline + factor * (currentElo - baseline)));
}

/**
 * Aggregates per-map win rates and identifies a player's best and worst maps.
 */
export function computeMapStats(entries: readonly MapResultEntry[]): PlayerMapStatsSummary {
  const buckets = new Map<string, { wins: number; losses: number }>();

  for (const entry of entries) {
    const prev = buckets.get(entry.map) ?? { wins: 0, losses: 0 };
    buckets.set(entry.map, {
      wins: prev.wins + (entry.won ? 1 : 0),
      losses: prev.losses + (entry.won ? 0 : 1),
    });
  }

  const stats: MapWinRateStat[] = [...buckets.entries()]
    .map(([map, counts]) => {
      const games = counts.wins + counts.losses;
      return {
        map,
        wins: counts.wins,
        losses: counts.losses,
        games,
        winRatePct: Math.round((counts.wins / games) * 100),
      };
    })
    .sort((a, b) => {
      if (b.winRatePct !== a.winRatePct) return b.winRatePct - a.winRatePct;
      if (b.games !== a.games) return b.games - a.games;
      return a.map.localeCompare(b.map);
    });

  if (stats.length === 0) {
    return { stats: [], bestMap: null, worstMap: null };
  }

  const bestMap = stats[0]!;
  const worstMap = stats.length >= 2 ? stats[stats.length - 1]! : null;

  return { stats, bestMap, worstMap };
}
