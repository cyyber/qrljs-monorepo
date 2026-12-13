import type { StateManager } from './stateManager.ts'

export interface GenesisAccount {
  balance?: bigint | string
  nonce?: bigint | number
  code?: Uint8Array | string
  storage?: Record<string, Uint8Array | string>
}

export type GenesisState = Record<string, GenesisAccount>

export async function applyGenesisState(
  stateManager: StateManager,
  genesis: GenesisState,
): Promise<void> {
  await stateManager.applyGenesisState(genesis)
}
