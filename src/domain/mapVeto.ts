import { ACTIVE_MAP_POOL, type StartingSide, type TeamSide } from './constants.js';
import { ConflictError, ForbiddenError, ValidationError } from './errors.js';

export type VetoPhase = 'BANNING' | 'SIDE_SELECT' | 'COMPLETE';

export interface MapVetoState {
  readonly phase: VetoPhase;
  readonly remainingMaps: readonly string[];
  readonly bannedMaps: readonly string[];
  readonly currentTurn: TeamSide | null;
  readonly selectedMap: string | null;
  readonly sidePickerTeam: TeamSide | null;
  readonly teamAStartingSide: StartingSide | null;
  readonly isComplete: boolean;
}

export function oppositeTeam(team: TeamSide): TeamSide {
  return team === 'A' ? 'B' : 'A';
}

export function oppositeSide(side: StartingSide): StartingSide {
  return side === 'ATTACK' ? 'DEFENSE' : 'ATTACK';
}

export function createVetoState(
  startingTurn: TeamSide = 'A',
  mapPool: readonly string[] = ACTIVE_MAP_POOL,
): MapVetoState {
  const uniqueMaps = [...new Set(mapPool)];
  if (uniqueMaps.length < 2) {
    throw new ValidationError('Map pool must contain at least 2 unique maps.');
  }
  return {
    phase: 'BANNING',
    remainingMaps: uniqueMaps,
    bannedMaps: [],
    currentTurn: startingTurn,
    selectedMap: null,
    sidePickerTeam: null,
    teamAStartingSide: null,
    isComplete: false,
  };
}

export function reconstructVetoState(
  bannedMaps: readonly string[],
  currentTurn: TeamSide | null,
  selectedMap: string | null,
  sidePickerTeam: TeamSide | null = null,
  teamAStartingSide: StartingSide | null = null,
  mapPool: readonly string[] = ACTIVE_MAP_POOL,
): MapVetoState {
  const bannedSet = new Set(bannedMaps);
  const remainingMaps = mapPool.filter((m) => !bannedSet.has(m));
  const resolvedMap =
    selectedMap ?? (remainingMaps.length === 1 ? (remainingMaps[0] ?? null) : null);

  if (resolvedMap !== null && teamAStartingSide !== null) {
    return {
      phase: 'COMPLETE',
      remainingMaps,
      bannedMaps: [...bannedMaps],
      currentTurn: null,
      selectedMap: resolvedMap,
      sidePickerTeam: null,
      teamAStartingSide,
      isComplete: true,
    };
  }

  if (resolvedMap !== null) {
    return {
      phase: 'SIDE_SELECT',
      remainingMaps,
      bannedMaps: [...bannedMaps],
      currentTurn: null,
      selectedMap: resolvedMap,
      sidePickerTeam: sidePickerTeam ?? 'A',
      teamAStartingSide: null,
      isComplete: false,
    };
  }

  return {
    phase: 'BANNING',
    remainingMaps,
    bannedMaps: [...bannedMaps],
    currentTurn: currentTurn ?? 'A',
    selectedMap: null,
    sidePickerTeam: null,
    teamAStartingSide: null,
    isComplete: false,
  };
}

export function applyMapBan(
  state: MapVetoState,
  mapName: string,
  actingTeam: TeamSide,
): MapVetoState {
  if (state.phase !== 'BANNING' || state.currentTurn === null) {
    throw new ConflictError('Map banning is already finished.');
  }
  if (actingTeam !== state.currentTurn) {
    throw new ForbiddenError(`It is currently Team ${state.currentTurn}'s turn to ban a map.`);
  }
  if (!state.remainingMaps.includes(mapName)) {
    throw new ValidationError(`Map "${mapName}" is not available to ban.`);
  }

  const nextRemaining = state.remainingMaps.filter((m) => m !== mapName);
  const nextBanned = [...state.bannedMaps, mapName];

  if (nextRemaining.length === 1) {
    // VCT rule: the captain who did NOT make the final ban picks starting side
    return {
      phase: 'SIDE_SELECT',
      remainingMaps: nextRemaining,
      bannedMaps: nextBanned,
      currentTurn: null,
      selectedMap: nextRemaining[0]!,
      sidePickerTeam: oppositeTeam(actingTeam),
      teamAStartingSide: null,
      isComplete: false,
    };
  }

  return {
    phase: 'BANNING',
    remainingMaps: nextRemaining,
    bannedMaps: nextBanned,
    currentTurn: oppositeTeam(state.currentTurn),
    selectedMap: null,
    sidePickerTeam: null,
    teamAStartingSide: null,
    isComplete: false,
  };
}

export function applySideSelection(
  state: MapVetoState,
  actingTeam: TeamSide,
  chosenSide: StartingSide,
): MapVetoState {
  if (state.phase !== 'SIDE_SELECT' || state.sidePickerTeam === null || !state.selectedMap) {
    throw new ConflictError('This match is not waiting for starting side selection.');
  }
  if (actingTeam !== state.sidePickerTeam) {
    throw new ForbiddenError(`Only Team ${state.sidePickerTeam}'s captain can pick the starting side.`);
  }

  const teamAStartingSide = actingTeam === 'A' ? chosenSide : oppositeSide(chosenSide);

  return {
    ...state,
    phase: 'COMPLETE',
    sidePickerTeam: null,
    teamAStartingSide,
    isComplete: true,
  };
}

export function autoBanRandomMap(
  state: MapVetoState,
  rng: () => number = Math.random,
): { readonly nextState: MapVetoState; readonly bannedMap: string } {
  if (state.phase !== 'BANNING' || state.currentTurn === null || state.remainingMaps.length <= 1) {
    throw new ConflictError('Map banning is already finished.');
  }
  const index = Math.floor(rng() * state.remainingMaps.length);
  const clampedIndex = Math.max(0, Math.min(state.remainingMaps.length - 1, index));
  const bannedMap = state.remainingMaps[clampedIndex]!;
  const nextState = applyMapBan(state, bannedMap, state.currentTurn);
  return { nextState, bannedMap };
}
