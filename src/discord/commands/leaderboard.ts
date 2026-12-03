import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { formatRoleLabel } from '../../domain/constants.js';
import { ValidationError } from '../../domain/errors.js';
import { getLeaderboard, getPlayerProfile } from '../../services/queueService.js';
import { buildLeaderboardPayload } from '../embeds/matchEmbeds.js';
import type { SlashCommand } from './types.js';

export const leaderboardCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('View the server in-house Elo leaderboard')
    .addIntegerOption((opt) =>
      opt.setName('page').setDescription('Page number').setMinValue(1),
    ),

  async execute(interaction) {
    if (!interaction.guildId || !interaction.guild) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const page = interaction.options.getInteger('page') ?? 1;
    const data = await getLeaderboard(interaction.guildId, page);
    const payload = buildLeaderboardPayload(
      interaction.guild.name,
      data.players,
      data.page,
      data.totalPages,
      data.totalPlayers,
      data.currentSeason,
    );
    await interaction.reply(payload);
  },
};

export const profileCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('profile')
    .setDescription('View server in-house Elo, roles, map win rates, and recent matches')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Server member to inspect (defaults to you)'),
    ),

  async execute(interaction) {
    if (!interaction.guildId) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const target = interaction.options.getUser('user') ?? interaction.user;
    const { player, serverRank, recentHistory, mapStats } = await getPlayerProfile(
      interaction.guildId,
      target.id,
    );

    const totalGames = player.wins + player.losses;
    const winRate = totalGames > 0 ? `${Math.round((player.wins / totalGames) * 100)}%` : '—';
    const riotLine = player.riotName
      ? `**${player.riotName}#${player.riotTag}** (${player.region?.toUpperCase() ?? '?'})`
      : '_Not linked — run `/link`_';
    const roleLine = player.secondaryRole
      ? `**${formatRoleLabel(player.primaryRole)}** / ${formatRoleLabel(player.secondaryRole)}`
      : `**${formatRoleLabel(player.primaryRole)}**`;

    const mapBreakdown =
      mapStats.bestMap
        ? [
            `Best: **${mapStats.bestMap.map}** — ${mapStats.bestMap.winRatePct}% (${mapStats.bestMap.wins}W-${mapStats.bestMap.losses}L)`,
            ...(mapStats.worstMap
              ? [
                  `Worst: **${mapStats.worstMap.map}** — ${mapStats.worstMap.winRatePct}% (${mapStats.worstMap.wins}W-${mapStats.worstMap.losses}L)`,
                ]
              : []),
          ].join('\n')
        : '_Play in-house matches to track per-map win rates._';

    const historyLines =
      recentHistory.length > 0
        ? recentHistory
            .map((entry) => {
              const won = entry.team !== null && entry.team === entry.match.winnerTeam;
              const delta =
                entry.eloDelta !== null
                  ? entry.eloDelta >= 0
                    ? `+${entry.eloDelta}`
                    : `${entry.eloDelta}`
                  : '0';
              return `${won ? '🟢' : '🔴'} **${entry.match.selectedMap ?? 'Unknown'}** • \`${delta} Elo\``;
            })
            .join('\n')
        : '_No completed in-house matches yet._';

    const embed = new EmbedBuilder()
      .setColor(0xff4655)
      .setTitle(`${target.username} — In-House Profile`)
      .setThumbnail(target.displayAvatarURL())
      .addFields(
        { name: 'Server Rank', value: `#${serverRank}`, inline: true },
        { name: 'In-House Elo', value: `\`${player.elo}\``, inline: true },
        { name: 'Record', value: `${player.wins}W - ${player.losses}L (${winRate})`, inline: true },
        { name: 'Preferred Roles', value: roleLine, inline: true },
        { name: 'Linked Riot ID', value: riotLine, inline: true },
        { name: 'Map Performance', value: mapBreakdown },
        { name: 'Recent In-House Matches', value: historyLines },
      )
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
  },
};
