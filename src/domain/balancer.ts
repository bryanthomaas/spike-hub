import {
  CORE_VALORANT_ROLES,
  QUEUE_SIZE,
  TEAM_SIZE,
  type CoreValorantRole,
  type RatedPlayer,
  type ValorantRole,
} from './constants.js';
import { calculateAverageElo } from './elo.js';
import { ValidationError } from './errors.js';

const HARD_ROLE_OVERLAP_PENALTY = 60;
const SOFT_ROLE_OVERLAP_PENALTY = 20;
const MISSING_CORE_ROLE_PENALTY = 45;

export interface BalancedTeams {
  readonly teamA: readonly RatedPlayer[];
  readonly teamB: readonly RatedPlayer[];
  readonly captainA: RatedPlayer;
  readonly captainB: RatedPlayer;
  readonly teamAAvgElo: number;
  readonly teamBAvgElo: number;
  readonly eloDiff: number;
  readonly rolePenaltyA: number;
  readonly rolePenaltyB: number;
  readonly totalRolePenalty: number;
}

function isCoreRole(role: ValorantRole | null | undefined): role is CoreValorantRole {
  return role !== undefined && role !== null && role !== 'FLEX';
}

/**
 * Scores a 5-player Valorant team's role composition in Elo-equivalent penalty points.
 * - `FLEX` players never cause overlap penalties and fill any uncovered core roles for free.
 * - Duplicate non-FLEX primaries incur a hard penalty (+60) unless a duplicate can pivot
 *   to an uncovered secondary role or secondary `FLEX` (+20 friction).
 * - Each of the 4 core roles (Duelist, Initiator, Controller, Sentinel) still uncovered
 *   after accounting for `FLEX` players adds +45 penalty.
 */
export function calculateTeamRolePenalty(team: readonly RatedPlayer[]): number {
  const covered = new Set<CoreValorantRole>();
  const primaryBuckets = new Map<CoreValorantRole, RatedPlayer[]>();
  let flexCount = 0;

  for (const player of team) {
    const primary = player.primaryRole ?? 'FLEX';
    if (primary === 'FLEX') {
      flexCount += 1;
    } else {
      covered.add(primary);
      const list = primaryBuckets.get(primary) ?? [];
      primaryBuckets.set(primary, [...list, player]);
    }
  }

  let penalty = 0;

  for (const [role, players] of primaryBuckets.entries()) {
    if (players.length <= 1) continue;

    // Keep one player on their primary; evaluate extra duplicates on their secondary flexibility
    const extras = players.slice(1);
    for (const extra of extras) {
      const secondary = extra.secondaryRole ?? null;
      if (secondary === 'FLEX') {
        flexCount += 1;
        penalty += SOFT_ROLE_OVERLAP_PENALTY;
      } else if (isCoreRole(secondary) && secondary !== role && !covered.has(secondary)) {
        covered.add(secondary);
        penalty += SOFT_ROLE_OVERLAP_PENALTY;
      } else {
        penalty += HARD_ROLE_OVERLAP_PENALTY;
      }
    }
  }

  const missingCoreRoles = CORE_VALORANT_ROLES.length - covered.size;
  const uncoveredAfterFlex = Math.max(0, missingCoreRoles - flexCount);
  penalty += uncoveredAfterFlex * MISSING_CORE_ROLE_PENALTY;

  return penalty;
}

function sortByEloDesc(players: readonly RatedPlayer[]): readonly RatedPlayer[] {
  return [...players].sort((a, b) => {
    if (b.elo !== a.elo) return b.elo - a.elo;
    return a.playerId.localeCompare(b.playerId);
  });
}

/**
 * Exhaustively evaluates all C(9,4) = 126 unique 5v5 partitions to minimize:
 *   objective = avgEloDiff + rolePenalty(teamA) + rolePenalty(teamB)
 * Tie-breaks by smaller Elo disparity, then smaller captain Elo gap.
 */
export function balanceTeams(players: readonly RatedPlayer[]): BalancedTeams {
  if (players.length !== QUEUE_SIZE) {
    throw new ValidationError(`Exactly ${QUEUE_SIZE} players are required to balance teams.`);
  }

  const uniqueIds = new Set(players.map((p) => p.playerId));
  if (uniqueIds.size !== QUEUE_SIZE) {
    throw new ValidationError('Duplicate players cannot be placed in the same match.');
  }

  const sorted = sortByEloDesc(players);
  const totalElo = sorted.reduce((sum, p) => sum + p.elo, 0);

  let bestObjective = Number.POSITIVE_INFINITY;
  let bestAvgDiff = Number.POSITIVE_INFINITY;
  let bestTopGap = Number.POSITIVE_INFINITY;
  let bestTeamAIndices: readonly number[] = [0, 1, 2, 3, 4];

  for (let i = 1; i <= 6; i++) {
    for (let j = i + 1; j <= 7; j++) {
      for (let k = j + 1; k <= 8; k++) {
        for (let l = k + 1; l <= 9; l++) {
          const teamAIndices = [0, i, j, k, l] as const;
          const teamASet = new Set<number>(teamAIndices);

          const candidateA: RatedPlayer[] = [];
          const candidateB: RatedPlayer[] = [];
          let sumA = 0;

          for (let idx = 0; idx < QUEUE_SIZE; idx++) {
            const p = sorted[idx]!;
            if (teamASet.has(idx)) {
              candidateA.push(p);
              sumA += p.elo;
            } else {
              candidateB.push(p);
            }
          }

          const sumB = totalElo - sumA;
          const avgDiff = Math.abs(sumA - sumB) / TEAM_SIZE;
          const rolePenalty =
            calculateTeamRolePenalty(candidateA) + calculateTeamRolePenalty(candidateB);
          const objective = avgDiff + rolePenalty;

          const topGap = Math.abs(candidateA[0]!.elo - candidateB[0]!.elo);

          if (
            objective < bestObjective ||
            (objective === bestObjective && avgDiff < bestAvgDiff) ||
            (objective === bestObjective && avgDiff === bestAvgDiff && topGap < bestTopGap)
          ) {
            bestObjective = objective;
            bestAvgDiff = avgDiff;
            bestTopGap = topGap;
            bestTeamAIndices = teamAIndices;
          }
        }
      }
    }
  }

  const teamASet = new Set(bestTeamAIndices);
  const teamA = sortByEloDesc(sorted.filter((_, idx) => teamASet.has(idx)));
  const teamB = sortByEloDesc(sorted.filter((_, idx) => !teamASet.has(idx)));

  const captainA = teamA[0];
  const captainB = teamB[0];
  if (!captainA || !captainB || teamA.length !== TEAM_SIZE || teamB.length !== TEAM_SIZE) {
    throw new ValidationError('Failed to partition players into two equal teams.');
  }

  const teamAAvgElo = Math.round(calculateAverageElo(teamA));
  const teamBAvgElo = Math.round(calculateAverageElo(teamB));
  const rolePenaltyA = calculateTeamRolePenalty(teamA);
  const rolePenaltyB = calculateTeamRolePenalty(teamB);

  return {
    teamA,
    teamB,
    captainA,
    captainB,
    teamAAvgElo,
    teamBAvgElo,
    eloDiff: Math.abs(teamAAvgElo - teamBAvgElo),
    rolePenaltyA,
    rolePenaltyB,
    totalRolePenalty: rolePenaltyA + rolePenaltyB,
  };
}
