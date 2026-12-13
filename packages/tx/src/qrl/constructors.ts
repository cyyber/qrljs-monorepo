import type { qrl } from '@theqrl/util'

import { DynamicFeeTransaction } from './dynamicFee.ts'

import type { DynamicFeeTxData } from './types.ts'

export function createDynamicFeeTransaction(data: DynamicFeeTxData): DynamicFeeTransaction {
  return new DynamicFeeTransaction(data)
}

export function createContractCreationTransaction(
  data: Omit<DynamicFeeTxData, 'to'>,
): DynamicFeeTransaction {
  return new DynamicFeeTransaction(data)
}

export function createContractCallTransaction(
  data: DynamicFeeTxData & { to: qrl.Address | Uint8Array | string },
): DynamicFeeTransaction {
  return new DynamicFeeTransaction(data)
}
