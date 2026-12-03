import { MatchStatus, Prisma, StartingSide, TeamSide, ValorantRole } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { balanceTeams } from '../domain/balancer.js';
import {
  DEFAULT_ELO,
  MAJORITY_VOTE_THRESHOLD,
  QUEUE_SIZE,
  type RatedPlayer,
  type ValorantRegion,
} from '../domain/constants.js';
import {
  calculateMatchEloUpdates,
  compressSeasonalElo,
  computeMapStats,
  type EloUpdate,
  seedEloFromValorantTier,
} from '../domain/elo.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../domain/errors.js';
import {
  applyMapBan,
  applySideSelection,
  autoBanRandomMap,
  reconstructVetoState,
} from '../domain/mapVeto.js';
import type { CustomMatchSyncData } from './henrikApi.js';

const ACTIVE_STATUSES: readonly MatchStatus[] = [
  MatchStatus.OPEN,
  MatchStatus.READY_CHECK,
  MatchStatus.MAP_VETO,
  MatchStatus.SIDE_SELECT,
  MatchStatus.IN_PROGRESS,
];

const matchInclude = {
  participants: {
    include: { player: true },
    orderBy: { joinedAt: 'asc' as const },
  },
} satisfies Prisma.MatchInclude;

export type MatchWithParticipants = Prisma.MatchGetPayload<{
  include: typeof matchInclude;
}>;

export interface MatchSettlementResult {
  readonly settled: boolean;
  readonly match: MatchWithParticipants;
  readonly eloUpdates: readonly EloUpdate[];
  readonly voteSummary: {
    readonly teamAVotes: number;
    readonly teamBVotes: number;
    readonly captainAVote: TeamSide | null;
    readonly captainBVote: TeamSide | null;
  };
}

export async function getOrCreatePlayer(guildId: string, discordId: string) {
  return prisma.player.upsert({
    where: { discordId_guildId: { discordId, guildId } },
    create: { discordId, guildId, elo: DEFAULT_ELO },
    update: {},
  });
}

export async function updatePlayerRoles(
  guildId: string,
  discordId: string,
  primaryRole: ValorantRole,
  secondaryRole: ValorantRole | null,
) {
  if (secondaryRole && secondaryRole === primaryRole) {
    throw new ValidationError('Primary and secondary roles must be different.');
  }

  const player = await getOrCreatePlayer(guildId, discordId);
  return prisma.player.update({
    where: { id: player.id },
    data: { primaryRole, secondaryRole },
  });
}

export async function linkRiotAccount(
  guildId: string,
  discordId: string,
  riotName: string,
  riotTag: string,
  region: ValorantRegion,
  competitiveTier?: number,
) {
  const existing = await prisma.player.findUnique({
    where: { discordId_guildId: { discordId, guildId } },
  });

  const seededElo =
    competitiveTier !== undefined ? seedEloFromValorantTier(competitiveTier) : DEFAULT_ELO;

  if (!existing) {
    return prisma.player.create({
      data: {
        discordId,
        guildId,
        riotName,
        riotTag,
        region,
        elo: seededElo,
      },
    });
  }

  const shouldSeedElo = existing.wins === 0 && existing.losses === 0 && competitiveTier !== undefined;

  return prisma.player.update({
    where: { id: existing.id },
    data: {
      riotName,
      riotTag,
      region,
      ...(shouldSeedElo ? { elo: seededElo } : {}),
    },
  });
}

export async function unlinkRiotAccount(guildId: string, discordId: string) {
  const existing = await prisma.player.findUnique({
    where: { discordId_guildId: { discordId, guildId } },
  });
  if (!existing || !existing.riotName) {
    throw new NotFoundError('You do not have a linked Riot ID in this server.');
  }

  return prisma.player.update({
    where: { id: existing.id },
    data: { riotName: null, riotTag: null, region: null },
  });
}

export async function getActiveMatchInChannel(
  guildId: string,
  channelId: string,
): Promise<MatchWithParticipants | null> {
  return prisma.match.findFirst({
    where: {
      guildId,
      channelId,
      status: { in: [...ACTIVE_STATUSES] },
    },
    include: matchInclude,
    orderBy: { createdAt: 'desc' },
  });
}

export async function getMatchById(matchId: string): Promise<MatchWithParticipants> {
  const match = await prisma.match.findUnique({
    where: { id: matchId },
    include: matchInclude,
  });
  if (!match) {
    throw new NotFoundError(`Match \`${matchId}\` was not found.`);
  }
  return match;
}

export async function createQueue(
  guildId: string,
  channelId: string,
  creatorDiscordId: string,
): Promise<MatchWithParticipants> {
  const existing = await getActiveMatchInChannel(guildId, channelId);
  if (existing) {
    throw new ConflictError(
      `There is already an active queue/match (\`${existing.id}\`) in this channel.`,
    );
  }

  const [creator, guildConfig] = await Promise.all([
    getOrCreatePlayer(guildId, creatorDiscordId),
    prisma.guildConfig.findUnique({ where: { guildId } }),
  ]);

  return prisma.match.create({
    data: {
      guildId,
      channelId,
      seasonNumber: guildConfig?.currentSeason ?? 1,
      status: MatchStatus.OPEN,
      participants: {
        create: { playerId: creator.id },
      },
    },
    include: matchInclude,
  });
}

export async function setMatchMessageId(matchId: string, messageId: string): Promise<void> {
  await prisma.match.update({
    where: { id: matchId },
    data: { messageId },
  });
}

export async function joinQueue(
  matchId: string,
  guildId: string,
  discordId: string,
): Promise<{ readonly match: MatchWithParticipants; readonly enteredReadyCheck: boolean }> {
  const player = await getOrCreatePlayer(guildId, discordId);

  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({
      where: { id: matchId },
      include: matchInclude,
    });
    if (!match) throw new NotFoundError('Queue not found.');
    if (match.status !== MatchStatus.OPEN) {
      throw new ConflictError('This queue is no longer open for new players.');
    }
    if (match.participants.some((p) => p.playerId === player.id)) {
      throw new ConflictError('You are already in this queue.');
    }
    if (match.participants.length >= QUEUE_SIZE) {
      throw new ConflictError('This queue is already full.');
    }

    await tx.matchParticipant.create({
      data: { matchId: match.id, playerId: player.id },
    });

    const nextCount = match.participants.length + 1;
    const enteredReadyCheck = nextCount >= QUEUE_SIZE;
    const nextStatus = enteredReadyCheck ? MatchStatus.READY_CHECK : MatchStatus.OPEN;

    const updated = await tx.match.update({
      where: { id: match.id },
      data: { status: nextStatus },
      include: matchInclude,
    });
    return { match: updated, enteredReadyCheck };
  });
}

export async function leaveQueue(
  matchId: string,
  guildId: string,
  discordId: string,
): Promise<MatchWithParticipants> {
  const player = await prisma.player.findUnique({
    where: { discordId_guildId: { discordId, guildId } },
  });
  if (!player) throw new NotFoundError('You are not in this queue.');

  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({
      where: { id: matchId },
      include: matchInclude,
    });
    if (!match) throw new NotFoundError('Queue not found.');
    if (match.status !== MatchStatus.OPEN) {
      throw new ConflictError('You can only leave while the queue is still open.');
    }

    const participant = match.participants.find((p) => p.playerId === player.id);
    if (!participant) {
      throw new ConflictError('You are not in this queue.');
    }

    await tx.matchParticipant.delete({ where: { id: participant.id } });

    return tx.match.findUniqueOrThrow({
      where: { id: match.id },
      include: matchInclude,
    });
  });
}

export async function markReady(
  matchId: string,
  discordId: string,
): Promise<{ readonly match: MatchWithParticipants; readonly advancedToVeto: boolean }> {
  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({
      where: { id: matchId },
      include: matchInclude,
    });
    if (!match) throw new NotFoundError('Match not found.');
    if (match.status !== MatchStatus.READY_CHECK) {
      throw new ConflictError('This match is not currently in Ready Check.');
    }

    const participant = match.participants.find((p) => p.player.discordId === discordId);
    if (!participant) {
      throw new ForbiddenError('You are not a participant in this match.');
    }

    if (!participant.isReady) {
      await tx.matchParticipant.update({
        where: { id: participant.id },
        data: { isReady: true },
      });
    }

    const updatedParticipants = match.participants.map((p) =>
      p.id === participant.id ? { ...p, isReady: true } : p,
    );

    const allReady =
      updatedParticipants.length === QUEUE_SIZE && updatedParticipants.every((p) => p.isReady);

    if (!allReady) {
      const refreshed = await tx.match.findUniqueOrThrow({
        where: { id: match.id },
        include: matchInclude,
      });
      return { match: refreshed, advancedToVeto: false };
    }

    // Balance 5v5 teams using Elo + preferred Valorant roles (including FLEX)
    const ratedPlayers: RatedPlayer[] = updatedParticipants.map((p) => ({
      playerId: p.playerId,
      discordId: p.player.discordId,
      elo: p.player.elo,
      primaryRole: p.player.primaryRole,
      secondaryRole: p.player.secondaryRole,
    }));
    const balanced = balanceTeams(ratedPlayers);
    const teamAIds = new Set(balanced.teamA.map((p) => p.playerId));

    await Promise.all(
      updatedParticipants.map((p) => {
        const team = teamAIds.has(p.playerId) ? TeamSide.A : TeamSide.B;
        const isCaptain =
          p.playerId === balanced.captainA.playerId || p.playerId === balanced.captainB.playerId;
        return tx.matchParticipant.update({
          where: { id: p.id },
          data: { team, isCaptain },
        });
      }),
    );

    const vetoMatch = await tx.match.update({
      where: { id: match.id },
      data: {
        status: MatchStatus.MAP_VETO,
        vetoTurn: TeamSide.A,
        bannedMaps: [],
        selectedMap: null,
        sidePickerTeam: null,
        teamAStartingSide: null,
      },
      include: matchInclude,
    });

    return { match: vetoMatch, advancedToVeto: true };
  });
}

export async function declineReady(
  matchId: string,
  discordId: string,
): Promise<MatchWithParticipants> {
  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({
      where: { id: matchId },
      include: matchInclude,
    });
    if (!match) throw new NotFoundError('Match not found.');
    if (match.status !== MatchStatus.READY_CHECK) {
      throw new ConflictError('This match is not in Ready Check.');
    }

    const participant = match.participants.find((p) => p.player.discordId === discordId);
    if (!participant) {
      throw new ForbiddenError('You are not a participant in this match.');
    }

    await tx.matchParticipant.delete({ where: { id: participant.id } });
    await tx.matchParticipant.updateMany({
      where: { matchId: match.id },
      data: { isReady: false },
    });

    return tx.match.update({
      where: { id: match.id },
      data: { status: MatchStatus.OPEN },
      include: matchInclude,
    });
  });
}

export async function expireReadyCheck(matchId: string): Promise<{
  readonly changed: boolean;
  readonly match: MatchWithParticipants | null;
  readonly kickedDiscordIds: readonly string[];
}> {
  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({
      where: { id: matchId },
      include: matchInclude,
    });
    if (!match || match.status !== MatchStatus.READY_CHECK) {
      return { changed: false, match: null, kickedDiscordIds: [] };
    }

    const unready = match.participants.filter((p) => !p.isReady);
    if (unready.length === 0) {
      return { changed: false, match, kickedDiscordIds: [] };
    }

    await tx.matchParticipant.deleteMany({
      where: { id: { in: unready.map((p) => p.id) } },
    });

    const remainingCount = match.participants.length - unready.length;
    if (remainingCount === 0) {
      const cancelled = await tx.match.update({
        where: { id: match.id },
        data: { status: MatchStatus.CANCELLED, completedAt: new Date() },
        include: matchInclude,
      });
      return {
        changed: true,
        match: cancelled,
        kickedDiscordIds: unready.map((p) => p.player.discordId),
      };
    }

    await tx.matchParticipant.updateMany({
      where: { matchId: match.id },
      data: { isReady: false },
    });

    const reopened = await tx.match.update({
      where: { id: match.id },
      data: { status: MatchStatus.OPEN },
      include: matchInclude,
    });

    return {
      changed: true,
      match: reopened,
      kickedDiscordIds: unready.map((p) => p.player.discordId),
    };
  });
}

export async function banMap(
  matchId: string,
  discordId: string,
  mapName: string,
): Promise<{ readonly match: MatchWithParticipants; readonly movedToSideSelect: boolean }> {
  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({
      where: { id: matchId },
      include: matchInclude,
    });
    if (!match) throw new NotFoundError('Match not found.');
    if (match.status !== MatchStatus.MAP_VETO) {
      throw new ConflictError('This match is not currently in Map Veto.');
    }

    const participant = match.participants.find((p) => p.player.discordId === discordId);
    if (!participant || !participant.isCaptain || !participant.team) {
      throw new ForbiddenError('Only team captains can ban maps during the veto.');
    }

    const currentState = reconstructVetoState(
      match.bannedMaps,
      match.vetoTurn,
      match.selectedMap,
      match.sidePickerTeam,
      match.teamAStartingSide,
    );
    const nextState = applyMapBan(currentState, mapName, participant.team);
    const movedToSideSelect = nextState.phase === 'SIDE_SELECT';

    const updatedMatch = await tx.match.update({
      where: { id: match.id },
      data: {
        bannedMaps: [...nextState.bannedMaps],
        vetoTurn: nextState.currentTurn,
        selectedMap: nextState.selectedMap,
        sidePickerTeam: nextState.sidePickerTeam,
        status: movedToSideSelect ? MatchStatus.SIDE_SELECT : MatchStatus.MAP_VETO,
      },
      include: matchInclude,
    });

    return { match: updatedMatch, movedToSideSelect };
  });
}

export async function autoBanVetoTurn(matchId: string): Promise<{
  readonly changed: boolean;
  readonly match: MatchWithParticipants | null;
  readonly bannedMap: string | null;
  readonly movedToSideSelect: boolean;
}> {
  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({
      where: { id: matchId },
      include: matchInclude,
    });
    if (!match || match.status !== MatchStatus.MAP_VETO) {
      return { changed: false, match: null, bannedMap: null, movedToSideSelect: false };
    }

    const currentState = reconstructVetoState(
      match.bannedMaps,
      match.vetoTurn,
      match.selectedMap,
      match.sidePickerTeam,
      match.teamAStartingSide,
    );
    const { nextState, bannedMap } = autoBanRandomMap(currentState);
    const movedToSideSelect = nextState.phase === 'SIDE_SELECT';

    const updatedMatch = await tx.match.update({
      where: { id: match.id },
      data: {
        bannedMaps: [...nextState.bannedMaps],
        vetoTurn: nextState.currentTurn,
        selectedMap: nextState.selectedMap,
        sidePickerTeam: nextState.sidePickerTeam,
        status: movedToSideSelect ? MatchStatus.SIDE_SELECT : MatchStatus.MAP_VETO,
      },
      include: matchInclude,
    });

    return { changed: true, match: updatedMatch, bannedMap, movedToSideSelect };
  });
}

export async function selectStartingSide(
  matchId: string,
  discordId: string,
  chosenSide: StartingSide,
): Promise<MatchWithParticipants> {
  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({
      where: { id: matchId },
      include: matchInclude,
    });
    if (!match) throw new NotFoundError('Match not found.');
    if (match.status !== MatchStatus.SIDE_SELECT) {
      throw new ConflictError('This match is not waiting for side selection.');
    }

    const participant = match.participants.find((p) => p.player.discordId === discordId);
    if (!participant || !participant.isCaptain || !participant.team) {
      throw new ForbiddenError('Only the designated team captain can pick the starting side.');
    }

    const currentState = reconstructVetoState(
      match.bannedMaps,
      match.vetoTurn,
      match.selectedMap,
      match.sidePickerTeam,
      match.teamAStartingSide,
    );
    const nextState = applySideSelection(currentState, participant.team, chosenSide);

    return tx.match.update({
      where: { id: match.id },
      data: {
        sidePickerTeam: null,
        teamAStartingSide: nextState.teamAStartingSide,
        status: MatchStatus.IN_PROGRESS,
      },
      include: matchInclude,
    });
  });
}

export async function substitutePlayer(
  guildId: string,
  channelId: string,
  outDiscordId: string,
  inDiscordId: string,
): Promise<MatchWithParticipants> {
  if (outDiscordId === inDiscordId) {
    throw new ValidationError('The outgoing and incoming players must be different.');
  }

  const incoming = await getOrCreatePlayer(guildId, inDiscordId);

  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findFirst({
      where: {
        guildId,
        channelId,
        status: { in: [...ACTIVE_STATUSES] },
      },
      include: matchInclude,
      orderBy: { createdAt: 'desc' },
    });
    if (!match) {
      throw new NotFoundError('There is no active queue or match in this channel.');
    }

    const outgoingParticipant = match.participants.find(
      (p) => p.player.discordId === outDiscordId,
    );
    if (!outgoingParticipant) {
      throw new NotFoundError(`<@${outDiscordId}> is not in the active match.`);
    }

    if (match.participants.some((p) => p.playerId === incoming.id)) {
      throw new ConflictError(`<@${inDiscordId}> is already in this match.`);
    }

    await tx.matchParticipant.update({
      where: { id: outgoingParticipant.id },
      data: {
        playerId: incoming.id,
        reportedWinner: null,
      },
    });

    return tx.match.findUniqueOrThrow({
      where: { id: match.id },
      include: matchInclude,
    });
  });
}

export async function attachVoiceChannels(
  matchId: string,
  teamAVoiceChannelId: string,
  teamBVoiceChannelId: string,
): Promise<MatchWithParticipants> {
  return prisma.match.update({
    where: { id: matchId },
    data: { teamAVoiceChannelId, teamBVoiceChannelId },
    include: matchInclude,
  });
}

async function settleMatchInsideTx(
  tx: Prisma.TransactionClient,
  match: MatchWithParticipants,
  winner: TeamSide,
  customMeta?: {
    readonly roundScoreA: number;
    readonly roundScoreB: number;
    readonly customMatchId: string;
    readonly mvpRiotId: string;
    readonly mvpAgent: string;
    readonly mvpAcs: number;
  },
): Promise<{ readonly match: MatchWithParticipants; readonly eloUpdates: readonly EloUpdate[] }> {
  const teamA: RatedPlayer[] = match.participants
    .filter((p) => p.team === TeamSide.A)
    .map((p) => ({ playerId: p.playerId, discordId: p.player.discordId, elo: p.player.elo }));
  const teamB: RatedPlayer[] = match.participants
    .filter((p) => p.team === TeamSide.B)
    .map((p) => ({ playerId: p.playerId, discordId: p.player.discordId, elo: p.player.elo }));

  const eloUpdates = calculateMatchEloUpdates(teamA, teamB, winner);

  await Promise.all(
    eloUpdates.map((update) =>
      Promise.all([
        tx.player.update({
          where: { id: update.playerId },
          data: {
            elo: update.eloAfter,
            wins: update.won ? { increment: 1 } : undefined,
            losses: !update.won ? { increment: 1 } : undefined,
          },
        }),
        tx.matchParticipant.update({
          where: { matchId_playerId: { matchId: match.id, playerId: update.playerId } },
          data: {
            eloBefore: update.eloBefore,
            eloDelta: update.eloDelta,
          },
        }),
      ]),
    ),
  );

  const completedMatch = await tx.match.update({
    where: { id: match.id },
    data: {
      status: MatchStatus.COMPLETED,
      winnerTeam: winner,
      completedAt: new Date(),
      ...(customMeta ?? {}),
    },
    include: matchInclude,
  });

  return { match: completedMatch, eloUpdates };
}

export async function reportMatchResult(
  matchId: string,
  discordId: string,
  winner: TeamSide,
  isAdminOverride: boolean,
): Promise<MatchSettlementResult> {
  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({
      where: { id: matchId },
      include: matchInclude,
    });
    if (!match) throw new NotFoundError('Match not found.');
    if (match.status !== MatchStatus.IN_PROGRESS) {
      throw new ConflictError('Only in-progress matches can be reported.');
    }

    const updatedParticipants = match.participants.map((p) => ({ ...p }));

    if (!isAdminOverride) {
      const idx = updatedParticipants.findIndex((p) => p.player.discordId === discordId);
      if (idx === -1) {
        throw new ForbiddenError('Only match participants or server admins can report the result.');
      }
      const participant = updatedParticipants[idx]!;
      await tx.matchParticipant.update({
        where: { id: participant.id },
        data: { reportedWinner: winner },
      });
      updatedParticipants[idx] = { ...participant, reportedWinner: winner };
    }

    const captainA = updatedParticipants.find((p) => p.team === TeamSide.A && p.isCaptain);
    const captainB = updatedParticipants.find((p) => p.team === TeamSide.B && p.isCaptain);
    const teamAVotes = updatedParticipants.filter((p) => p.reportedWinner === TeamSide.A).length;
    const teamBVotes = updatedParticipants.filter((p) => p.reportedWinner === TeamSide.B).length;

    const captainsAgreed =
      captainA?.reportedWinner != null &&
      captainB?.reportedWinner != null &&
      captainA.reportedWinner === captainB.reportedWinner;
    const majorityWinner: TeamSide | null =
      teamAVotes >= MAJORITY_VOTE_THRESHOLD
        ? TeamSide.A
        : teamBVotes >= MAJORITY_VOTE_THRESHOLD
          ? TeamSide.B
          : null;

    const settledWinner: TeamSide | null = isAdminOverride
      ? winner
      : captainsAgreed
        ? captainA.reportedWinner
        : majorityWinner;

    const voteSummary = {
      teamAVotes,
      teamBVotes,
      captainAVote: captainA?.reportedWinner ?? null,
      captainBVote: captainB?.reportedWinner ?? null,
    };

    if (!settledWinner) {
      const refreshed = await tx.match.findUniqueOrThrow({
        where: { id: match.id },
        include: matchInclude,
      });
      return { settled: false, match: refreshed, eloUpdates: [], voteSummary };
    }

    const settled = await settleMatchInsideTx(tx, match, settledWinner);
    return { settled: true, match: settled.match, eloUpdates: settled.eloUpdates, voteSummary };
  });
}

export async function syncCustomMatchResult(
  matchId: string,
  winner: TeamSide,
  customData: CustomMatchSyncData,
): Promise<{ readonly match: MatchWithParticipants; readonly eloUpdates: readonly EloUpdate[] }> {
  return prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({
      where: { id: matchId },
      include: matchInclude,
    });
    if (!match) throw new NotFoundError('Match not found.');
    if (match.status !== MatchStatus.IN_PROGRESS) {
      throw new ConflictError('Only in-progress matches can be synced.');
    }

    const winningRounds = Math.max(customData.roundsRed, customData.roundsBlue);
    const losingRounds = Math.min(customData.roundsRed, customData.roundsBlue);

    return settleMatchInsideTx(tx, match, winner, {
      roundScoreA: winner === TeamSide.A ? winningRounds : losingRounds,
      roundScoreB: winner === TeamSide.B ? winningRounds : losingRounds,
      customMatchId: customData.matchId,
      mvpRiotId: customData.mvp.riotId,
      mvpAgent: customData.mvp.agent,
      mvpAcs: customData.mvp.acs,
    });
  });
}

export async function cancelMatch(matchId: string): Promise<MatchWithParticipants> {
  const match = await getMatchById(matchId);
  if (!ACTIVE_STATUSES.includes(match.status)) {
    throw new ConflictError('This match is already completed or cancelled.');
  }

  return prisma.match.update({
    where: { id: match.id },
    data: {
      status: MatchStatus.CANCELLED,
      completedAt: new Date(),
    },
    include: matchInclude,
  });
}

export async function getLeaderboard(guildId: string, page = 1, pageSize = 10) {
  const safePage = Math.max(1, Math.floor(page));
  const [totalPlayers, players, guildConfig] = await Promise.all([
    prisma.player.count({ where: { guildId } }),
    prisma.player.findMany({
      where: { guildId },
      orderBy: [{ elo: 'desc' }, { wins: 'desc' }, { id: 'asc' }],
      skip: (safePage - 1) * pageSize,
      take: pageSize,
    }),
    prisma.guildConfig.findUnique({ where: { guildId } }),
  ]);

  const totalPages = Math.max(1, Math.ceil(totalPlayers / pageSize));
  return {
    players,
    page: safePage,
    totalPages,
    totalPlayers,
    currentSeason: guildConfig?.currentSeason ?? 1,
  };
}

export async function getPlayerProfile(guildId: string, discordId: string) {
  const player = await getOrCreatePlayer(guildId, discordId);

  const [rankHigherCount, allCompleted] = await Promise.all([
    prisma.player.count({
      where: {
        guildId,
        OR: [
          { elo: { gt: player.elo } },
          { elo: player.elo, wins: { gt: player.wins } },
        ],
      },
    }),
    prisma.matchParticipant.findMany({
      where: {
        playerId: player.id,
        match: { status: MatchStatus.COMPLETED },
      },
      include: {
        match: {
          select: {
            id: true,
            selectedMap: true,
            winnerTeam: true,
            completedAt: true,
          },
        },
      },
      orderBy: { match: { completedAt: 'desc' } },
    }),
  ]);

  const mapEntries = allCompleted
    .filter((entry) => entry.match.selectedMap !== null && entry.team !== null)
    .map((entry) => ({
      map: entry.match.selectedMap!,
      won: entry.team === entry.match.winnerTeam,
    }));

  return {
    player,
    serverRank: rankHigherCount + 1,
    recentHistory: allCompleted.slice(0, 5),
    mapStats: computeMapStats(mapEntries),
  };
}

export async function resetSeason(guildId: string, customName?: string) {
  return prisma.$transaction(async (tx) => {
    const activeCount = await tx.match.count({
      where: { guildId, status: { in: [...ACTIVE_STATUSES] } },
    });
    if (activeCount > 0) {
      throw new ConflictError(
        'Cannot reset the season while there is an active queue or live match. Finish or cancel it first.',
      );
    }

    const config = await tx.guildConfig.upsert({
      where: { guildId },
      create: { guildId, currentSeason: 1 },
      update: {},
    });

    const players = await tx.player.findMany({
      where: { guildId },
      orderBy: [{ elo: 'desc' }, { wins: 'desc' }, { id: 'asc' }],
    });

    const rankedPlayers = players.filter((p) => p.wins + p.losses > 0);
    const archivedSeasonNumber = config.currentSeason;
    const seasonName = customName?.trim() || `Season ${archivedSeasonNumber}`;

    const season = await tx.season.create({
      data: {
        guildId,
        seasonNumber: archivedSeasonNumber,
        name: seasonName,
        standings: {
          create: rankedPlayers.map((p, index) => ({
            playerId: p.id,
            discordId: p.discordId,
            finalRank: index + 1,
            finalElo: p.elo,
            wins: p.wins,
            losses: p.losses,
          })),
        },
      },
      include: {
        standings: { orderBy: { finalRank: 'asc' }, take: 10 },
      },
    });

    // Soft-compress all server players' Elo toward 1000 and reset W/L for the new season
    await Promise.all(
      players.map((p) =>
        tx.player.update({
          where: { id: p.id },
          data: {
            elo: compressSeasonalElo(p.elo),
            wins: 0,
            losses: 0,
          },
        }),
      ),
    );

    const nextSeasonNumber = archivedSeasonNumber + 1;
    await tx.guildConfig.update({
      where: { guildId },
      data: { currentSeason: nextSeasonNumber },
    });

    return {
      archivedSeason: season,
      compressedCount: players.length,
      nextSeasonNumber,
    };
  });
}

export async function getSeasonHistory(guildId: string, seasonNumber?: number) {
  const seasons = await prisma.season.findMany({
    where: { guildId },
    orderBy: { seasonNumber: 'desc' },
    select: { seasonNumber: true, name: true },
  });

  if (seasons.length === 0) {
    throw new NotFoundError('No archived seasons exist yet in this server.');
  }

  const targetNumber = seasonNumber ?? seasons[0]!.seasonNumber;
  const season = await prisma.season.findUnique({
    where: { guildId_seasonNumber: { guildId, seasonNumber: targetNumber } },
    include: {
      standings: { orderBy: { finalRank: 'asc' }, take: 10 },
    },
  });

  if (!season) {
    throw new NotFoundError(`Season #${targetNumber} was not found.`);
  }

  return { season, availableSeasons: seasons };
}

export async function updateGuildVoiceConfig(
  guildId: string,
  voiceCategoryId: string | null,
  autoVoiceEnabled: boolean,
) {
  return prisma.guildConfig.upsert({
    where: { guildId },
    create: { guildId, voiceCategoryId, autoVoiceEnabled },
    update: { voiceCategoryId, autoVoiceEnabled },
  });
}
