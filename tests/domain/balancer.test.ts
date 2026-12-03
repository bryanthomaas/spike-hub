import { describe, expect, it } from 'vitest';
import { balanceTeams, calculateTeamRolePenalty } from '../../src/domain/balancer.js';
import type { RatedPlayer, ValorantRole } from '../../src/domain/constants.js';
import { ValidationError } from '../../src/domain/errors.js';

function makePlayers(elos: number[]): RatedPlayer[] {
  return elos.map((elo, i) => ({
    playerId: `p-${String(i).padStart(2, '0')}`,
    discordId: `d-${i}`,
    elo,
  }));
}

function makeRolePlayer(
  id: string,
  elo: number,
  primaryRole: ValorantRole,
  secondaryRole: ValorantRole | null = null,
): RatedPlayer {
  return {
    playerId: id,
    discordId: `d-${id}`,
    elo,
    primaryRole,
    secondaryRole,
  };
}

describe('5v5 Role-Aware Team Balancer', () => {
  it('finds an exact zero-difference partition when one exists', () => {
    const players = makePlayers([1800, 1800, 1400, 1400, 1100, 1100, 900, 900, 700, 700]);
    const result = balanceTeams(players);

    expect(result.teamA).toHaveLength(5);
    expect(result.teamB).toHaveLength(5);
    expect(result.eloDiff).toBe(0);
    expect(result.totalRolePenalty).toBe(0);
    expect(result.captainA.elo).toBe(1800);
    expect(result.captainB.elo).toBe(1800);
  });

  it('minimizes average Elo disparity with extreme outliers', () => {
    const players = makePlayers([2000, 1400, 1350, 1300, 1250, 1200, 1150, 1100, 1050, 1000]);
    const result = balanceTeams(players);

    expect(result.eloDiff).toBe(0);
    expect(result.teamAAvgElo).toBe(1280);
    expect(result.teamBAvgElo).toBe(1280);
    expect(result.captainA.elo).toBe(2000);
    expect(result.captainB.elo).toBe(1400);
  });

  it('scores balanced compositions with FLEX at zero penalty and penalizes stacked one-tricks', () => {
    const balancedWithFlex = [
      makeRolePlayer('1', 1200, 'DUELIST'),
      makeRolePlayer('2', 1200, 'INITIATOR'),
      makeRolePlayer('3', 1200, 'CONTROLLER'),
      makeRolePlayer('4', 1200, 'SENTINEL'),
      makeRolePlayer('5', 1200, 'FLEX'),
    ];
    expect(calculateTeamRolePenalty(balancedWithFlex)).toBe(0);

    const allFlex = [
      makeRolePlayer('1', 1200, 'FLEX'),
      makeRolePlayer('2', 1200, 'FLEX'),
      makeRolePlayer('3', 1200, 'FLEX'),
      makeRolePlayer('4', 1200, 'FLEX'),
      makeRolePlayer('5', 1200, 'FLEX'),
    ];
    expect(calculateTeamRolePenalty(allFlex)).toBe(0);

    const stackedSentinels = [
      makeRolePlayer('1', 1200, 'SENTINEL'),
      makeRolePlayer('2', 1200, 'SENTINEL'),
      makeRolePlayer('3', 1200, 'SENTINEL'),
      makeRolePlayer('4', 1200, 'DUELIST'),
      makeRolePlayer('5', 1200, 'INITIATOR'),
    ];
    const softOverlapWithSecondary = [
      makeRolePlayer('1', 1200, 'SENTINEL'),
      makeRolePlayer('2', 1200, 'SENTINEL', 'CONTROLLER'),
      makeRolePlayer('3', 1200, 'DUELIST'),
      makeRolePlayer('4', 1200, 'INITIATOR'),
      makeRolePlayer('5', 1200, 'FLEX'),
    ];
    expect(calculateTeamRolePenalty(stackedSentinels)).toBeGreaterThan(
      calculateTeamRolePenalty(softOverlapWithSecondary),
    );
    expect(calculateTeamRolePenalty(softOverlapWithSecondary)).toBe(20);
  });

  it('splits role one-tricks across opposite teams and uses FLEX to complete both comps', () => {
    const players: RatedPlayer[] = [
      makeRolePlayer('d1', 1300, 'DUELIST'),
      makeRolePlayer('d2', 1290, 'DUELIST'),
      makeRolePlayer('i1', 1250, 'INITIATOR'),
      makeRolePlayer('i2', 1240, 'INITIATOR'),
      makeRolePlayer('c1', 1200, 'CONTROLLER'),
      makeRolePlayer('c2', 1190, 'CONTROLLER'),
      makeRolePlayer('s1', 1150, 'SENTINEL'),
      makeRolePlayer('s2', 1140, 'SENTINEL'),
      makeRolePlayer('f1', 1100, 'FLEX'),
      makeRolePlayer('f2', 1090, 'FLEX'),
    ];

    const result = balanceTeams(players);
    expect(result.totalRolePenalty).toBe(0);
    expect(result.eloDiff).toBeLessThanOrEqual(20);

    const rolesA = new Set(result.teamA.map((p) => p.primaryRole));
    const rolesB = new Set(result.teamB.map((p) => p.primaryRole));
    expect(rolesA.size).toBe(5);
    expect(rolesB.size).toBe(5);
  });

  it('does not mutate the input array and assigns all 10 unique players', () => {
    const players = makePlayers([1000, 1200, 950, 1450, 800, 1100, 1300, 900, 1050, 1150]);
    const snapshot = [...players];
    const result = balanceTeams(players);

    expect(players).toEqual(snapshot);
    const assigned = new Set([...result.teamA, ...result.teamB].map((p) => p.playerId));
    expect(assigned.size).toBe(10);
  });

  it('rejects queues that do not have exactly 10 unique players', () => {
    expect(() => balanceTeams(makePlayers([1000, 1000, 1000]))).toThrow(ValidationError);

    const dupes = makePlayers([1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]);
    dupes[9] = dupes[0]!;
    expect(() => balanceTeams(dupes)).toThrow(ValidationError);
  });
});
