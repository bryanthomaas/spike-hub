import { ValorantRole } from '@prisma/client';
import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { formatRoleLabel, VALORANT_ROLES } from '../../domain/constants.js';
import { ValidationError } from '../../domain/errors.js';
import { updatePlayerRoles } from '../../services/queueService.js';
import type { SlashCommand } from './types.js';

const roleChoices = VALORANT_ROLES.map((r) => ({
  name: formatRoleLabel(r),
  value: r,
}));

export const rolesCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('roles')
    .setDescription('Set your primary and optional secondary Valorant roles for 5v5 balancing')
    .addStringOption((opt) =>
      opt
        .setName('primary')
        .setDescription('Your main role (pick Flex if you fill any role)')
        .setRequired(true)
        .addChoices(...roleChoices),
    )
    .addStringOption((opt) =>
      opt
        .setName('secondary')
        .setDescription('Optional backup role if someone else shares your primary')
        .addChoices(...roleChoices),
    ),

  async execute(interaction) {
    if (!interaction.guildId) {
      throw new ValidationError('This command can only be used inside a server.');
    }

    const primary = interaction.options.getString('primary', true) as ValorantRole;
    const secondary = (interaction.options.getString('secondary') as ValorantRole | null) ?? null;

    const updated = await updatePlayerRoles(
      interaction.guildId,
      interaction.user.id,
      primary,
      secondary,
    );

    const roleSummary = updated.secondaryRole
      ? `**${formatRoleLabel(updated.primaryRole)}** (Secondary: **${formatRoleLabel(updated.secondaryRole)}**)`
      : `**${formatRoleLabel(updated.primaryRole)}**`;

    await interaction.reply({
      content: `Updated your in-house role preference to ${roleSummary}. The 5v5 balancer will factor this into your next lobby.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
