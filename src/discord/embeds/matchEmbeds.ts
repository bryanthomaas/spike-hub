import { MatchStatus, StartingSide, TeamSide, type Player } from '@prisma/client';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import { formatRoleLabel, QUEUE_SIZE } from '../../domain/constants.js';
import { oppositeSide, reconstructVetoState } from '../../domain/mapVeto.js';
import type {
  ValorantMatchSummary,
  ValorantStatsBundle,
} from '../../services/henrikApi.js';
import type { MatchWithParticipants } from '../../services/queueService.js';

const COLORS = {
  VALORANT_RED: 0xff4655,
  AMBER: 0xf59e0b,
  EMERALD: 0x10b981,
  BLUE: 0x3b82f6,
  SLATE: 0x64748b,
} as const;

function shortMatchId(id: string): string {
  return id.slice(-6).toUpperCase();
}

function formatSideLabel(side: StartingSide): string {
  return side === StartingSide.ATTACK ? 'Attack' : 'Defense';
}

function formatTeamList(
  participants: MatchWithParticipants['participants'],
  team: TeamSide,
  showDelta = false,
): string {
  const members = participants
    .filter((p) => p.team === team)
    .sort((a, b) => Number(b.isCaptain) - Number(a.isCaptain) || b.player.elo - a.player.elo);

  if (members.length === 0) return '_No players assigned_';

  return members
    .map((m) => {
      const cap = m.isCaptain ? '**[C]** ' : '';
      const role = formatRoleLabel(m.player.primaryRole);
      const deltaStr =
        showDelta && m.eloDelta !== null
          ? ` (${m.eloDelta >= 0 ? `+${m.eloDelta}` : m.eloDelta})`
          : '';
      return `${cap}<@${m.player.discordId}> — \`${m.player.elo}\` • ${role}${deltaStr}`;
    })
    .join('\n');
}

function teamAverageElo(participants: MatchWithParticipants['participants'], team: TeamSide): number {
  const members = participants.filter((p) => p.team === team);
  if (members.length === 0) return 0;
  return Math.round(members.reduce((sum, p) => sum + p.player.elo, 0) / members.length);
}

export function buildMatchMessagePayload(match: MatchWithParticipants): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const tag = `#${shortMatchId(match.id)}`;

  if (match.status === MatchStatus.OPEN) {
    const playerLines =
      match.participants.length > 0
        ? match.participants
            .map((p, idx) => {
              const role = formatRoleLabel(p.player.primaryRole);
              const riot = p.player.riotName ? ` • \`${p.player.riotName}#${p.player.riotTag}\`` : '';
              return `${idx + 1}. <@${p.player.discordId}> (\`${p.player.elo}\` • ${role})${riot}`;
            })
            .join('\n')
        : '_Queue is empty. Click Join to start!_';

    const embed = new EmbedBuilder()
      .setColor(COLORS.VALORANT_RED)
      .setTitle(`Valorant 10-Man Queue ${tag} • Season ${match.seasonNumber}`)
      .setDescription(
        `Players in queue: **${match.participants.length} / ${QUEUE_SIZE}**\nSet preferred roles anytime with \`/roles\`.`,
      )
      .addFields({ name: 'Lobby Roster', value: playerLines })
      .setFooter({ text: `Match ID: ${match.id}` })
      .setTimestamp(match.updatedAt);

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`queue:join:${match.id}`)
        .setLabel('Join Queue')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`queue:leave:${match.id}`)
        .setLabel('Leave')
        .setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [row] };
  }

  if (match.status === MatchStatus.READY_CHECK) {
    const readyCount = match.participants.filter((p) => p.isReady).length;
    const statusLines = match.participants
      .map(
        (p) =>
          `${p.isReady ? '✅' : '⏳'} <@${p.player.discordId}> (\`${p.player.elo}\` • ${formatRoleLabel(p.player.primaryRole)})`,
      )
      .join('\n');

    const embed = new EmbedBuilder()
      .setColor(COLORS.AMBER)
      .setTitle(`Ready Check ${tag} (${readyCount}/${QUEUE_SIZE})`)
      .setDescription(
        'All 10 slots are filled! Click **Ready** within **60s** to lock in and auto-balance teams by Elo + roles.',
      )
      .addFields({ name: 'Players', value: statusLines })
      .setFooter({ text: `Match ID: ${match.id}` })
      .setTimestamp(match.updatedAt);

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`ready:accept:${match.id}`)
        .setLabel('Ready')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`ready:decline:${match.id}`)
        .setLabel('Decline')
        .setStyle(ButtonStyle.Danger),
    );

    return { embeds: [embed], components: [row] };
  }

  if (match.status === MatchStatus.MAP_VETO) {
    const veto = reconstructVetoState(
      match.bannedMaps,
      match.vetoTurn,
      match.selectedMap,
      match.sidePickerTeam,
      match.teamAStartingSide,
    );
    const activeCaptain = match.participants.find(
      (p) => p.team === veto.currentTurn && p.isCaptain,
    );

    const embed = new EmbedBuilder()
      .setColor(COLORS.AMBER)
      .setTitle(`Map Veto ${tag}`)
      .setDescription(
        activeCaptain
          ? `**Team ${veto.currentTurn}'s Turn to Ban** (30s timer) — Captain: <@${activeCaptain.player.discordId}>`
          : `**Team ${veto.currentTurn}'s Turn to Ban** (30s timer)`,
      )
      .addFields(
        {
          name: `Team A (Avg ${teamAverageElo(match.participants, TeamSide.A)})`,
          value: formatTeamList(match.participants, TeamSide.A),
          inline: true,
        },
        {
          name: `Team B (Avg ${teamAverageElo(match.participants, TeamSide.B)})`,
          value: formatTeamList(match.participants, TeamSide.B),
          inline: true,
        },
        {
          name: 'Map Pool',
          value: [
            `**Remaining:** ${veto.remainingMaps.join(', ')}`,
            `**Banned:** ${veto.bannedMaps.length > 0 ? veto.bannedMaps.map((m) => `~~${m}~~`).join(', ') : '_None yet_'}`,
          ].join('\n'),
        },
      )
      .setFooter({ text: `Match ID: ${match.id}` })
      .setTimestamp(match.updatedAt);

    const rows: ActionRowBuilder<ButtonBuilder>[] = [];
    for (let i = 0; i < veto.remainingMaps.length; i += 5) {
      const slice = veto.remainingMaps.slice(i, i + 5);
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        slice.map((mapName) =>
          new ButtonBuilder()
            .setCustomId(`veto:ban:${match.id}:${mapName}`)
            .setLabel(`Ban ${mapName}`)
            .setStyle(ButtonStyle.Danger),
        ),
      );
      rows.push(row);
    }

    return { embeds: [embed], components: rows };
  }

  if (match.status === MatchStatus.SIDE_SELECT) {
    const sidePicker = match.sidePickerTeam ?? TeamSide.A;
    const pickerCaptain = match.participants.find(
      (p) => p.team === sidePicker && p.isCaptain,
    );

    const embed = new EmbedBuilder()
      .setColor(COLORS.AMBER)
      .setTitle(`Side Selection ${tag} — ${match.selectedMap ?? 'TBD'}`)
      .setDescription(
        pickerCaptain
          ? `**Map Locked: ${match.selectedMap}**\nTeam ${sidePicker} Captain (<@${pickerCaptain.player.discordId}>), choose your starting side:`
          : `**Map Locked: ${match.selectedMap}**\nTeam ${sidePicker} Captain, choose your starting side:`,
      )
      .addFields(
        {
          name: `Team A (Avg ${teamAverageElo(match.participants, TeamSide.A)})`,
          value: formatTeamList(match.participants, TeamSide.A),
          inline: true,
        },
        {
          name: `Team B (Avg ${teamAverageElo(match.participants, TeamSide.B)})`,
          value: formatTeamList(match.participants, TeamSide.B),
          inline: true,
        },
      )
      .setFooter({ text: `Match ID: ${match.id}` })
      .setTimestamp(match.updatedAt);

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`side:pick:${match.id}:ATTACK`)
        .setLabel('Start Attack')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`side:pick:${match.id}:DEFENSE`)
        .setLabel('Start Defense')
        .setStyle(ButtonStyle.Primary),
    );

    return { embeds: [embed], components: [row] };
  }

  if (match.status === MatchStatus.IN_PROGRESS) {
    const teamAVotes = match.participants.filter((p) => p.reportedWinner === TeamSide.A).length;
    const teamBVotes = match.participants.filter((p) => p.reportedWinner === TeamSide.B).length;
    const teamASide = match.teamAStartingSide ? formatSideLabel(match.teamAStartingSide) : null;
    const teamBSide = match.teamAStartingSide
      ? formatSideLabel(oppositeSide(match.teamAStartingSide))
      : null;

    const voiceInfo =
      match.teamAVoiceChannelId && match.teamBVoiceChannelId
        ? `\n**Voice Channels:** <#${match.teamAVoiceChannelId}> • <#${match.teamBVoiceChannelId}>`
        : '';

    const embed = new EmbedBuilder()
      .setColor(COLORS.BLUE)
      .setTitle(`Match Live ${tag} — ${match.selectedMap ?? 'TBD'}`)
      .setDescription(
        `Report the winner below, or run \`/sync\` after the custom game to import exact score & Match MVP.${voiceInfo}`,
      )
      .addFields(
        {
          name: `Team A${teamASide ? ` (${teamASide})` : ''} • Avg ${teamAverageElo(match.participants, TeamSide.A)}`,
          value: formatTeamList(match.participants, TeamSide.A),
          inline: true,
        },
        {
          name: `Team B${teamBSide ? ` (${teamBSide})` : ''} • Avg ${teamAverageElo(match.participants, TeamSide.B)}`,
          value: formatTeamList(match.participants, TeamSide.B),
          inline: true,
        },
        {
          name: 'Result Votes (Both Captains or 6/10 Players)',
          value: `Team A: **${teamAVotes}** • Team B: **${teamBVotes}**`,
        },
      )
      .setFooter({ text: `Match ID: ${match.id}` })
      .setTimestamp(match.updatedAt);

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`report:win:${match.id}:A`)
        .setLabel('Team A Won')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`report:win:${match.id}:B`)
        .setLabel('Team B Won')
        .setStyle(ButtonStyle.Primary),
    );

    return { embeds: [embed], components: [row] };
  }

  if (match.status === MatchStatus.COMPLETED) {
    const scorePart =
      match.roundScoreA !== null && match.roundScoreB !== null
        ? ` • Score: **${match.roundScoreA}–${match.roundScoreB}**`
        : '';
    const mvpPart =
      match.mvpRiotId && match.mvpAgent && match.mvpAcs !== null
        ? `\n**Match MVP:** \`${match.mvpRiotId}\` (${match.mvpAgent} • ${match.mvpAcs} ACS)`
        : '';

    const embed = new EmbedBuilder()
      .setColor(COLORS.EMERALD)
      .setTitle(`Match Complete ${tag} — Team ${match.winnerTeam} Wins!`)
      .setDescription(
        `**Map:** ${match.selectedMap ?? 'Unknown'}${scorePart} • Elo ratings updated.${mvpPart}`,
      )
      .addFields(
        {
          name: `Team A ${match.winnerTeam === TeamSide.A ? '🏆' : ''}`,
          value: formatTeamList(match.participants, TeamSide.A, true),
          inline: true,
        },
        {
          name: `Team B ${match.winnerTeam === TeamSide.B ? '🏆' : ''}`,
          value: formatTeamList(match.participants, TeamSide.B, true),
          inline: true,
        },
      )
      .setFooter({ text: `Match ID: ${match.id}` })
      .setTimestamp(match.completedAt ?? match.updatedAt);

    return { embeds: [embed], components: [] };
  }

  const embed = new EmbedBuilder()
    .setColor(COLORS.SLATE)
    .setTitle(`Match Cancelled ${tag}`)
    .setDescription('This in-house lobby was cancelled. No Elo changes were recorded.')
    .setFooter({ text: `Match ID: ${match.id}` })
    .setTimestamp(match.completedAt ?? match.updatedAt);

  return { embeds: [embed], components: [] };
}

export function buildStatsEmbed(
  riotId: string,
  region: string,
  bundle: ValorantStatsBundle,
): EmbedBuilder {
  const { mmr } = bundle;
  const rrDelta = mmr.lastChange >= 0 ? `+${mmr.lastChange}` : `${mmr.lastChange}`;
  const peakText = mmr.peakRank
    ? `${mmr.peakRank}${mmr.peakSeason ? ` (${mmr.peakSeason.toUpperCase()})` : ''}`
    : 'N/A';

  const recentForm =
    bundle.recentMatches.length > 0
      ? bundle.recentMatches
          .map(
            (m) =>
              `${m.won ? '🟢' : '🔴'} **${m.map}** (${m.agent}) — \`${m.roundsWon}-${m.roundsLost}\` • ${m.kills}/${m.deaths}/${m.assists} (${m.acs} ACS)`,
          )
          .join('\n')
      : '_No recent competitive matches found._';

  const embed = new EmbedBuilder()
    .setColor(COLORS.VALORANT_RED)
    .setTitle(`${riotId} • Competitive Profile`)
    .setDescription(`Region: **${region.toUpperCase()}**`)
    .addFields(
      {
        name: 'Current Rank',
        value: `**${mmr.rankName}**\n${mmr.rr} RR (Last: \`${rrDelta}\`)`,
        inline: true,
      },
      { name: 'Peak Rank', value: peakText, inline: true },
      {
        name: 'Recent (Last 5)',
        value:
          bundle.recentMatches.length > 0
            ? `K/D: **${bundle.averageKd}** • HS: **${bundle.averageHsPct}%** • WR: **${bundle.winRatePct}%**${bundle.topAgent ? ` • Top: **${bundle.topAgent}**` : ''}`
            : '_Insufficient data_',
      },
      { name: 'Recent Competitive Matches', value: recentForm },
    )
    .setFooter({ text: 'Powered by HenrikDev Valorant API' })
    .setTimestamp();

  if (mmr.rankIconUrl) {
    embed.setThumbnail(mmr.rankIconUrl);
  }

  return embed;
}

export function buildLatestMatchEmbed(
  riotId: string,
  match: ValorantMatchSummary,
): EmbedBuilder {
  const kd = (match.kills / Math.max(1, match.deaths)).toFixed(2);
  return new EmbedBuilder()
    .setColor(match.won ? COLORS.EMERALD : COLORS.VALORANT_RED)
    .setTitle(`${riotId} — Latest Match (${match.won ? 'Victory' : 'Defeat'})`)
    .setDescription(
      `**${match.map}** • ${match.mode} • Score: **${match.roundsWon}–${match.roundsLost}**`,
    )
    .addFields(
      { name: 'Agent', value: match.agent, inline: true },
      { name: 'K / D / A', value: `${match.kills} / ${match.deaths} / ${match.assists} (${kd} K/D)`, inline: true },
      { name: 'ACS / HS%', value: `${match.acs} ACS • ${match.headshotPct}% HS`, inline: true },
    )
    .setFooter({ text: `Match ID: ${match.matchId}` })
    .setTimestamp(match.playedAtUnix * 1000);
}

export function buildLeaderboardPayload(
  guildName: string,
  players: readonly Player[],
  page: number,
  totalPages: number,
  totalPlayers: number,
  currentSeason = 1,
  pageSize = 10,
): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const offset = (page - 1) * pageSize;
  const rows =
    players.length > 0
      ? players
          .map((p, i) => {
            const rank = offset + i + 1;
            const total = p.wins + p.losses;
            const wr = total > 0 ? `${Math.round((p.wins / total) * 100)}%` : '—';
            const role = formatRoleLabel(p.primaryRole);
            const riot = p.riotName ? ` (${p.riotName}#${p.riotTag})` : '';
            return `**#${rank}** <@${p.discordId}>${riot} — \`${p.elo} Elo\` • ${role} • ${p.wins}W-${p.losses}L (${wr})`;
          })
          .join('\n')
      : '_No ranked in-house players yet. Start a match with `/queue create`!_';

  const embed = new EmbedBuilder()
    .setColor(COLORS.VALORANT_RED)
    .setTitle(`${guildName} — Season ${currentSeason} Leaderboard`)
    .setDescription(rows)
    .setFooter({ text: `Page ${page}/${totalPages} • ${totalPlayers} players` })
    .setTimestamp();

  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (totalPages > 1) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`lb:page:${page - 1}`)
          .setLabel('Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page <= 1),
        new ButtonBuilder()
          .setCustomId(`lb:page:${page + 1}`)
          .setLabel('Next')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page >= totalPages),
      ),
    );
  }

  return { embeds: [embed], components };
}
