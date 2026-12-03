import { describe, expect, it } from 'vitest';
import { DEFAULT_ELO, MIN_ELO, type RatedPlayer } from '../../src/domain/constants.js';
import {
  calculateExpectedScore,
  calculateMatchEloUpdates,
  compressSeasonalElo,
  computeMapStats,
  seedEloFromValorantTier,
} from '../../src/domain/elo.js';
import { ValidationError } from '../../src/domain/errors.js';

function makeTeam(prefix: string, elos: number[]): RatedPlayer[] {
  return elos.map((elo, idx) => ({
    playerId: `${prefix}-${idx}`,
    discordId: `disc-${prefix}-${idx}`,
    elo,
  }));
}

describe('Elo Engine', () => {
  it('returns 0.5 expected score for equal ratings', () => {
    expect(calculateExpectedScore(1000, 1000)).toBeCloseTo(0.5, 5);
  });

  it('produces symmetric zero-sum deltas for evenly matched teams', () => {
    const teamA = makeTeam('a', [1000, 1000, 1000, 1000, 1000]);
    const teamB = makeTeam('b', [1000, 1000, 1000, 1000, 1000]);

    const updates = calculateMatchEloUpdates(teamA, teamB, 'A', 32);
    expect(updates).toHaveLength(10);

    const winners = updates.filter((u) => u.won);
    const losers = updates.filter((u) => !u.won);
    expect(winners.every((u) => u.eloDelta === 16 && u.eloAfter === 1016)).toBe(true);
    expect(losers.every((u) => u.eloDelta === -16 && u.eloAfter === 984)).toBe(true);

    const netDelta = updates.reduce((sum, u) => sum + u.eloDelta, 0);
    expect(netDelta).toBe(0);
  });

  it('awards larger Elo gains for an underdog upset than a favorite win', () => {
    const underdog = makeTeam('u', [900, 900, 900, 900, 900]);
    const favorite = makeTeam('f', [1300, 1300, 1300, 1300, 1300]);

    const upsetUpdates = calculateMatchEloUpdates(underdog, favorite, 'A', 32);
    const expectedUpdates = calculateMatchEloUpdates(underdog, favorite, 'B', 32);

    const upsetGain = upsetUpdates.find((u) => u.playerId === 'u-0')!.eloDelta;
    const favoriteGain = expectedUpdates.find((u) => u.playerId === 'f-0')!.eloDelta;

    expect(upsetGain).toBeGreaterThan(25);
    expect(favoriteGain).toBeLessThan(8);
    expect(upsetGain).toBeGreaterThan(favoriteGain);
  });

  it('never drops a player below MIN_ELO', () => {
    const lowTeam = makeTeam('l', [MIN_ELO + 5, 1000, 1000, 1000, 1000]);
    const otherTeam = makeTeam('o', [1000, 1000, 1000, 1000, 1000]);

    const updates = calculateMatchEloUpdates(lowTeam, otherTeam, 'B', 32);
    const floorPlayer = updates.find((u) => u.playerId === 'l-0')!;
    expect(floorPlayer.eloAfter).toBe(MIN_ELO);
    expect(floorPlayer.eloDelta).toBe(-5);
  });

  it('validates non-empty teams and positive K-factor', () => {
    const team = makeTeam('a', [1000]);
    expect(() => calculateMatchEloUpdates([], team, 'A')).toThrow(ValidationError);
    expect(() => calculateMatchEloUpdates(team, team, 'A', 0)).toThrow(ValidationError);
  });

  it('seeds initial Elo accurately from Valorant competitive tiers', () => {
    expect(seedEloFromValorantTier(0)).toBe(DEFAULT_ELO);
    expect(seedEloFromValorantTier(3)).toBe(600);
    expect(seedEloFromValorantTier(12)).toBe(1050);
    expect(seedEloFromValorantTier(27)).toBe(1800);
    expect(seedEloFromValorantTier(99)).toBe(1800);
  });

  it('soft-compresses seasonal Elo toward 1000 and enforces MIN_ELO', () => {
    expect(compressSeasonalElo(1600)).toBe(1300);
    expect(compressSeasonalElo(700)).toBe(850);
    expect(compressSeasonalElo(1000)).toBe(1000);
    expect(compressSeasonalElo(100, 100, 0.5)).toBe(MIN_ELO);
    expect(() => compressSeasonalElo(1200, 1000, 1.5)).toThrow(ValidationError);
  });

  it('computes per-map win rates and identifies best and worst maps', () => {
    const summary = computeMapStats([
      { map: 'Ascent', won: true },
      { map: 'Ascent', won: true },
      { map: 'Ascent', won: false },
      { map: 'Bind', won: false },
      { map: 'Bind', won: false },
      { map: 'Haven', won: true },
    ]);

    expect(summary.bestMap).toEqual({
      map: 'Haven',
      wins: 1,
      losses: 0,
      games: 1,
      winRatePct: 100,
    });
    expect(summary.worstMap).toEqual({
      map: 'Bind',
      wins: 0,
      losses: 2,
      games: 2,
      winRatePct: 0,
    });
    expect(summary.stats).toHaveLength(3);

    const single = computeMapStats([{ map: 'Lotus', won: true }]);
    expect(single.bestMap?.map).toBe('Lotus');
    expect(single.worstMap).toBeNull();
    expect(computeMapStats([]).bestMap).toBeNull();
  });
});
