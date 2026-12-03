import {
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { ForbiddenError, ValidationError } from '../../domain/errors.js';
import { getSeasonHistory, resetSeason } from '../../services/queueService.js';
import type { SlashCommand } from './types.js';

export const seasonCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('season')
    .setDescription('Manage in-house seasons and view archived season leaderboards')
    .addSubcommand((sub) =>
      sub
        .setName('reset')
        .setDescription('Archive current standings and soft-compress Elo toward 1000 (Admin only)')
        .addStringOption((opt) =>
          opt
            .setName('name')
            .setDescription('Optional label for the archived season (e.g. "Episode 9 Act 1")')
            .setMaxLength(50),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('history')
        .setDescription('View archived leaderboard standings from a past season')
        .addIntegerOption((opt) =>
          opt.setName('season').setDescription('Season number (defaults to most recent)').setMinValue(1),
        ),
    ),

  async execute(interaction) {
    if (!interaction.guildId || !interaction.guild) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const sub = interaction.options.getSubcommand(true);

    if (sub === 'reset') {
      const isAdmin = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
      if (!isAdmin) {
        throw new ForbiddenError('Only administrators with Manage Server permission can reset the season.');
      }

      const customName = interaction.options.getString('name') ?? undefined;
      const result = await resetSeason(interaction.guildId, customName);

      const topLines =
        result.archivedSeason.standings.length > 0
          ? result.archivedSeason.standings
              .slice(0, 5)
              .map(
                (s) =>
                  `**#${s.finalRank}** <@${s.discordId}> — \`${s.finalElo} Elo\` (${s.wins}W-${s.losses}L)`,
              )
              .join('\n')
          : '_No completed matches were recorded this season._';

      const embed = new EmbedBuilder()
        .setColor(0xff4655)
        .setTitle(`Season Reset — ${result.archivedSeason.name} Archived`)
        .setDescription(
          `Soft-compressed **${result.compressedCount}** players' Elo toward \`1000\` (` +
            '`R_new = 1000 + 0.5 * (R_old - 1000)`' +
            `) and started **Season ${result.nextSeasonNumber}**.`,
        )
        .addFields({ name: 'Final Top 5', value: topLines })
        .setTimestamp();

      await interaction.reply({ embeds: [embed] });
      return;
    }

    if (sub === 'history') {
      const seasonNumber = interaction.options.getInteger('season') ?? undefined;
      const { season, availableSeasons } = await getSeasonHistory(
        interaction.guildId,
        seasonNumber,
      );

      const lines =
        season.standings.length > 0
          ? season.standings
              .map((s) => {
                const total = s.wins + s.losses;
                const wr = total > 0 ? `${Math.round((s.wins / total) * 100)}%` : '—';
                return `**#${s.finalRank}** <@${s.discordId}> — \`${s.finalElo} Elo\` • ${s.wins}W-${s.losses}L (${wr})`;
              })
              .join('\n')
          : '_No ranked players in this season._';

      const seasonList = availableSeasons.map((s) => `#${s.seasonNumber}`).join(', ');
      const embed = new EmbedBuilder()
        .setColor(0x3b82f6)
        .setTitle(`${interaction.guild.name} — ${season.name} (Season #${season.seasonNumber})`)
        .setDescription(lines)
        .setFooter({ text: `Archived seasons: ${seasonList}` })
        .setTimestamp(season.archivedAt);

      await interaction.reply({ embeds: [embed] });
    }
  },
};
