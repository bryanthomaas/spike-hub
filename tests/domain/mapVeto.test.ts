import { describe, expect, it } from 'vitest';
import { ACTIVE_MAP_POOL } from '../../src/domain/constants.js';
import { ConflictError, ForbiddenError, ValidationError } from '../../src/domain/errors.js';
import {
  applyMapBan,
  applySideSelection,
  autoBanRandomMap,
  createVetoState,
  reconstructVetoState,
} from '../../src/domain/mapVeto.js';

describe('Map Veto & Side Selection State Machine', () => {
  it('alternates 6 bans, hands side pick to the non-final-banning captain, and completes on side pick', () => {
    let state = createVetoState('A');
    expect(state.phase).toBe('BANNING');
    expect(state.remainingMaps).toHaveLength(ACTIVE_MAP_POOL.length);

    const bans: Array<readonly ['A' | 'B', string]> = [
      ['A', 'Abyss'],
      ['B', 'Bind'],
      ['A', 'Lotus'],
      ['B', 'Pearl'],
      ['A', 'Split'],
      ['B', 'Haven'], // Team B makes the final ban -> Team A picks starting side
    ];

    for (const [team, map] of bans) {
      state = applyMapBan(state, map, team);
    }

    expect(state.phase).toBe('SIDE_SELECT');
    expect(state.selectedMap).toBe('Ascent');
    expect(state.sidePickerTeam).toBe('A');
    expect(state.currentTurn).toBeNull();
    expect(state.isComplete).toBe(false);

    // Wrong captain cannot pick side
    expect(() => applySideSelection(state, 'B', 'ATTACK')).toThrow(ForbiddenError);

    const finalState = applySideSelection(state, 'A', 'DEFENSE');
    expect(finalState.phase).toBe('COMPLETE');
    expect(finalState.isComplete).toBe(true);
    expect(finalState.teamAStartingSide).toBe('DEFENSE');
    expect(finalState.sidePickerTeam).toBeNull();
  });

  it('inverts teamAStartingSide correctly when Team B is the side picker', () => {
    let state = createVetoState('A', ['Ascent', 'Bind']);
    state = applyMapBan(state, 'Bind', 'A'); // Team A made last ban -> Team B picks side
    expect(state.sidePickerTeam).toBe('B');

    const finalState = applySideSelection(state, 'B', 'ATTACK');
    expect(finalState.teamAStartingSide).toBe('DEFENSE');
    expect(finalState.isComplete).toBe(true);
  });

  it('rejects out-of-turn bans, invalid maps, and bans after banning ends', () => {
    const initial = createVetoState('A', ['Ascent', 'Bind', 'Haven']);

    expect(() => applyMapBan(initial, 'Ascent', 'B')).toThrow(ForbiddenError);
    expect(() => applyMapBan(initial, 'Icebox', 'A')).toThrow(ValidationError);

    const step1 = applyMapBan(initial, 'Ascent', 'A');
    expect(() => applyMapBan(step1, 'Ascent', 'B')).toThrow(ValidationError);

    const step2 = applyMapBan(step1, 'Bind', 'B');
    expect(step2.phase).toBe('SIDE_SELECT');
    expect(step2.selectedMap).toBe('Haven');
    expect(() => applyMapBan(step2, 'Haven', 'A')).toThrow(ConflictError);
  });

  it('supports deterministic random auto-ban on timeout', () => {
    const initial = createVetoState('A', ['Ascent', 'Bind', 'Haven']);
    const { nextState, bannedMap } = autoBanRandomMap(initial, () => 0.5);

    expect(bannedMap).toBe('Bind');
    expect(nextState.bannedMaps).toEqual(['Bind']);
    expect(nextState.currentTurn).toBe('B');
    expect(initial.bannedMaps).toEqual([]);
  });

  it('reconstructs persisted state across BANNING, SIDE_SELECT, and COMPLETE phases', () => {
    const banning = reconstructVetoState(['Abyss', 'Bind'], 'A', null);
    expect(banning.phase).toBe('BANNING');
    expect(banning.currentTurn).toBe('A');

    const sideSelect = reconstructVetoState(
      ['Abyss', 'Bind', 'Haven', 'Lotus', 'Pearl', 'Split'],
      null,
      'Ascent',
      'B',
      null,
    );
    expect(sideSelect.phase).toBe('SIDE_SELECT');
    expect(sideSelect.sidePickerTeam).toBe('B');

    const complete = reconstructVetoState(
      ['Abyss', 'Bind', 'Haven', 'Lotus', 'Pearl', 'Split'],
      null,
      'Ascent',
      null,
      'ATTACK',
    );
    expect(complete.phase).toBe('COMPLETE');
    expect(complete.isComplete).toBe(true);
    expect(complete.teamAStartingSide).toBe('ATTACK');
  });
});
