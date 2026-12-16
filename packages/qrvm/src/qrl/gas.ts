import { VMError, VMOutOfGas } from './errors.ts'
import { WORD_BYTES } from './uint512.ts'

export const GAS = {
  quickStep: 2n,
  fastestStep: 3n,
  fastStep: 5n,
  midStep: 8n,
  slowStep: 10n,
  extStep: 20n,
  warmStorageRead: 100n,
  coldAccountAccess: 2600n,
  coldSload: 2100n,
  callValueTransfer: 9000n,
  callStipend: 2300n,
  callNewAccount: 25000n,
  create: 32000n,
  create2: 32000n,
  createData: 200n,
  copy: 3n,
  exp: 10n,
  expByte: 50n,
  initCodeWord: 2n,
  jumpdest: 1n,
  keccak256: 30n,
  keccak256Word: 6n,
  keccak512: 60n,
  keccak512Word: 12n,
  log: 375n,
  logData: 8n,
  logTopic: 375n,
  memory: 3n,
  quadCoeffDiv: 512n,
  sloadEip2200: 800n,
  sstoreSentryEip2200: 2300n,
  sstoreSetEip2200: 20000n,
  sstoreResetEip2200: 5000n,
  sstoreClearsScheduleRefundEip2200: 15000n,
  sstoreClearsScheduleRefundEip3529: 4800n,
} as const

// The most memory go-qrl puts a cost on: 2^32 - 1 words of 64 bytes, the most
// whose number, squared, still fits in 64 bits.
export const MAX_MEMORY_GAS_SIZE = 0x3fffffffc0n
export const CALL_CREATE_DEPTH = 1024
export const MAX_CODE_SIZE = 24576
export const MAX_INIT_CODE_SIZE = 49152

export interface DynamicGasOptions {
  memoryCurrentBytes?: bigint | number
  memoryTargetBytes?: bigint | number
  copySizeBytes?: bigint | number
  hashSizeBytes?: bigint | number
  logDataSizeBytes?: bigint | number
  logTopicCount?: bigint | number
  initCodeSizeBytes?: bigint | number
  exponentByteLength?: bigint | number
  callInputOffset?: bigint | number
  callInputSizeBytes?: bigint | number
  callOutputOffset?: bigint | number
  callOutputSizeBytes?: bigint | number
  transfersValue?: boolean
  createsAccount?: boolean
  warmAccess?: boolean
}

export function baseGas(opcode: number): bigint {
  if (!Number.isInteger(opcode) || opcode < 0 || opcode > 0xff) {
    throw new VMError('Unsupported QRL opcode=' + opcode)
  }

  if (opcode >= 0x60 && opcode <= 0x9f) {
    return GAS.fastestStep
  }
  if (opcode >= 0xa0 && opcode <= 0xaf) {
    return GAS.fastestStep
  }
  if (opcode >= 0xb0 && opcode <= 0xbf) {
    return GAS.fastestStep
  }
  if (opcode >= 0xc0 && opcode <= 0xc4) {
    return 0n
  }

  switch (opcode) {
    case 0x00:
    case 0xf3:
    case 0xfd:
      return 0n
    case 0x01:
    case 0x03:
    case 0x10:
    case 0x11:
    case 0x12:
    case 0x13:
    case 0x14:
    case 0x15:
    case 0x16:
    case 0x17:
    case 0x18:
    case 0x19:
    case 0x1a:
    case 0x1b:
    case 0x1c:
    case 0x1d:
    case 0x35:
    case 0x37:
    case 0x39:
    case 0x3e:
    case 0x51:
    case 0x52:
    case 0x53:
    case 0x5e:
      return GAS.fastestStep

    case 0x02:
    case 0x04:
    case 0x05:
    case 0x06:
    case 0x07:
    case 0x0b:
    case 0x1e:
    case 0x47:
      return GAS.fastStep

    case 0x08:
    case 0x09:
    case 0x56:
      return GAS.midStep

    case 0x57:
      return GAS.slowStep

    case 0x20:
      return GAS.keccak256
    case 0x21:
      return GAS.keccak512

    case 0x31:
    case 0x3b:
    case 0x3c:
    case 0x3f:
    case 0x5c:
    case 0x5d:
    case 0xf1:
    case 0xf4:
    case 0xfa:
      return GAS.warmStorageRead

    case 0x40:
      return GAS.extStep

    case 0x30:
    case 0x32:
    case 0x33:
    case 0x34:
    case 0x36:
    case 0x38:
    case 0x3a:
    case 0x3d:
    case 0x41:
    case 0x42:
    case 0x43:
    case 0x44:
    case 0x45:
    case 0x46:
    case 0x48:
    case 0x50:
    case 0x58:
    case 0x59:
    case 0x5a:
    case 0x5f:
      return GAS.quickStep

    case 0x5b:
      return GAS.jumpdest

    case 0x0a:
    case 0x54:
    case 0x55:
      return 0n

    case 0xf0:
      return GAS.create

    case 0xf5:
      return GAS.create2

    default:
      throw new VMError('Unsupported QRL opcode=0x' + opcode.toString(16))
  }
}

export function wordGas(sizeBytes: bigint | number): bigint {
  const size = toNonNegativeBigInt(sizeBytes, 'sizeBytes')
  if (size === 0n) {
    return 0n
  }
  return (size + BigInt(WORD_BYTES) - 1n) / BigInt(WORD_BYTES)
}

export function memoryTotalGas(sizeBytes: bigint | number): bigint {
  const size = toNonNegativeBigInt(sizeBytes, 'sizeBytes')
  if (size === 0n) {
    return 0n
  }
  if (size > MAX_MEMORY_GAS_SIZE) {
    // go-qrl cannot cost this much memory, and fails for lack of gas.
    throw new VMOutOfGas(0n, 'QRL memory gas size overflow: ' + size.toString())
  }

  const words = wordGas(size)
  return words * GAS.memory + (words * words) / GAS.quadCoeffDiv
}

export function memoryExpansionGas(
  currentBytes: bigint | number,
  targetBytes: bigint | number,
): bigint {
  const current = toNonNegativeBigInt(currentBytes, 'currentBytes')
  const target = toNonNegativeBigInt(targetBytes, 'targetBytes')
  if (target <= current) {
    return 0n
  }
  return memoryTotalGas(target) - memoryTotalGas(current)
}

export function copyGas(sizeBytes: bigint | number): bigint {
  return wordGas(sizeBytes) * GAS.copy
}

export function keccak256DynamicGas(sizeBytes: bigint | number): bigint {
  return wordGas(sizeBytes) * GAS.keccak256Word
}

export function keccak512DynamicGas(sizeBytes: bigint | number): bigint {
  return wordGas(sizeBytes) * GAS.keccak512Word
}

export function logDynamicGas(topicCount: bigint | number, dataSizeBytes: bigint | number): bigint {
  const topics = toNonNegativeBigInt(topicCount, 'topicCount')
  const dataSize = toNonNegativeBigInt(dataSizeBytes, 'dataSizeBytes')
  return GAS.log + topics * GAS.logTopic + dataSize * GAS.logData
}

export function createInitCodeGas(sizeBytes: bigint | number): bigint {
  return wordGas(sizeBytes) * GAS.initCodeWord
}

// CREATE2 hashes its init code with Keccak-512 to derive the address.
export function create2InitCodeGas(sizeBytes: bigint | number): bigint {
  return createInitCodeGas(sizeBytes) + keccak512DynamicGas(sizeBytes)
}

// What a creation pays to store the code its init code returned.
export function codeDepositGas(sizeBytes: bigint | number): bigint {
  return toNonNegativeBigInt(sizeBytes, 'sizeBytes') * GAS.createData
}

export function expDynamicGas(exponentByteLength: bigint | number): bigint {
  return GAS.exp + toNonNegativeBigInt(exponentByteLength, 'exponentByteLength') * GAS.expByte
}

export interface SStoreDynamicGasOptions {
  gasRemaining: bigint
  currentEqualsValue: boolean
  originalEqualsCurrent: boolean
  originalIsEmpty: boolean
  currentIsEmpty: boolean
  valueIsEmpty: boolean
  originalEqualsValue: boolean
  warmAccess: boolean
}

export interface SStoreDynamicGasResult {
  gasCost: bigint
  refundDelta: bigint
}

export function sLoadDynamicGas(warmAccess: boolean): bigint {
  return warmAccess ? GAS.warmStorageRead : GAS.coldSload
}

export function sStoreDynamicGas(options: SStoreDynamicGasOptions): SStoreDynamicGasResult {
  if (options.gasRemaining <= GAS.sstoreSentryEip2200) {
    // go-qrl fails here for lack of gas, before it has a cost for the store.
    throw new VMOutOfGas(0n, 'QRL SSTORE sentry gas not met')
  }

  const accessCost = options.warmAccess ? 0n : GAS.coldSload
  if (options.currentEqualsValue) {
    return { gasCost: accessCost + GAS.warmStorageRead, refundDelta: 0n }
  }

  if (options.originalEqualsCurrent) {
    if (options.originalIsEmpty) {
      return { gasCost: accessCost + GAS.sstoreSetEip2200, refundDelta: 0n }
    }
    return {
      gasCost: accessCost + (GAS.sstoreResetEip2200 - GAS.coldSload),
      refundDelta: options.valueIsEmpty ? GAS.sstoreClearsScheduleRefundEip3529 : 0n,
    }
  }

  let refundDelta = 0n
  if (!options.originalIsEmpty) {
    if (options.currentIsEmpty) {
      refundDelta -= GAS.sstoreClearsScheduleRefundEip3529
    } else if (options.valueIsEmpty) {
      refundDelta += GAS.sstoreClearsScheduleRefundEip3529
    }
  }
  if (options.originalEqualsValue) {
    if (options.originalIsEmpty) {
      refundDelta += GAS.sstoreSetEip2200 - GAS.warmStorageRead
    } else {
      refundDelta += GAS.sstoreResetEip2200 - GAS.coldSload - GAS.warmStorageRead
    }
  }

  return { gasCost: accessCost + GAS.warmStorageRead, refundDelta }
}

export interface CallDynamicGasOptions {
  memoryCurrentBytes: bigint | number
  inputOffset: bigint | number
  inputSizeBytes: bigint | number
  outputOffset: bigint | number
  outputSizeBytes: bigint | number
  transfersValue?: boolean
  createsAccount?: boolean
  warmAccess?: boolean
}

export function callDynamicGas(options: CallDynamicGasOptions): bigint {
  let gas = memoryExpansionGas(
    options.memoryCurrentBytes,
    maxMemoryTarget(
      options.inputOffset,
      options.inputSizeBytes,
      options.outputOffset,
      options.outputSizeBytes,
    ),
  )
  if (options.warmAccess === false) {
    gas += GAS.coldAccountAccess - GAS.warmStorageRead
  }
  if (options.transfersValue === true) {
    gas += GAS.callValueTransfer
    if (options.createsAccount === true) {
      gas += GAS.callNewAccount
    }
  }
  return gas
}

/**
 * The gas a call hands over. `coldAccessGas` is the part of `base` that an
 * account pays for which is not warm yet: it only tells what a trace has as
 * the cost of a call that the gas does not pay for.
 */
export function childCallGas(
  availableGas: bigint,
  base: bigint,
  requestedGas: bigint,
  coldAccessGas = 0n,
): bigint {
  if (base > availableGas) {
    throw new VMOutOfGas(unpaidCallGas(availableGas, base, requestedGas, coldAccessGas))
  }
  const allocatableGas = availableGas - base
  const eip150Gas = allocatableGas - allocatableGas / 64n
  return requestedGas < eip150Gas ? requestedGas : eip150Gas
}

// What go-qrl has as the cost of a call it cannot pay for. It charges for an
// account that is not warm first, and has no cost if that fails. Then it
// works out the gas to hand over in 64 bits, where taking more than there is
// wraps around: so that the gas which was asked for comes out as handed
// over, and is part of the cost.
function unpaidCallGas(
  availableGas: bigint,
  base: bigint,
  requestedGas: bigint,
  coldAccessGas: bigint,
): bigint {
  if (coldAccessGas > availableGas) {
    return 0n
  }
  const wrapped = BigInt.asUintN(64, availableGas - base)
  const allButOne64th = wrapped - wrapped / 64n
  return base + (requestedGas < allButOne64th ? requestedGas : allButOne64th)
}

function maxMemoryTarget(
  firstOffset: bigint | number,
  firstSize: bigint | number,
  secondOffset: bigint | number,
  secondSize: bigint | number,
): bigint {
  const first = memoryTarget(firstOffset, firstSize, 'first')
  const second = memoryTarget(secondOffset, secondSize, 'second')
  return first > second ? first : second
}

function memoryTarget(
  offsetInput: bigint | number,
  sizeInput: bigint | number,
  name: string,
): bigint {
  const offset = toNonNegativeBigInt(offsetInput, name + 'Offset')
  const size = toNonNegativeBigInt(sizeInput, name + 'Size')
  return size === 0n ? 0n : offset + size
}

export function dynamicGas(opcode: number, options: DynamicGasOptions = {}): bigint {
  const memoryGas = memoryExpansionGas(
    options.memoryCurrentBytes ?? 0n,
    options.memoryTargetBytes ?? 0n,
  )

  switch (opcode) {
    case 0x20:
      return memoryGas + keccak256DynamicGas(options.hashSizeBytes ?? 0n)
    case 0x21:
      return memoryGas + keccak512DynamicGas(options.hashSizeBytes ?? 0n)
    case 0x37:
    case 0x39:
    case 0x3c:
    case 0x3e:
    case 0x5e:
      return memoryGas + copyGas(options.copySizeBytes ?? 0n)
    case 0x0a:
      return expDynamicGas(options.exponentByteLength ?? 0n)
    case 0xc0:
    case 0xc1:
    case 0xc2:
    case 0xc3:
    case 0xc4:
      return (
        memoryGas +
        logDynamicGas(
          options.logTopicCount ?? BigInt(opcode - 0xc0),
          options.logDataSizeBytes ?? 0n,
        )
      )
    case 0xf0:
      return memoryGas + createInitCodeGas(options.initCodeSizeBytes ?? 0n)
    case 0xf5:
      return memoryGas + create2InitCodeGas(options.initCodeSizeBytes ?? 0n)
    case 0xf1:
      return callDynamicGas({
        memoryCurrentBytes: options.memoryCurrentBytes ?? 0n,
        inputOffset: options.callInputOffset ?? 0n,
        inputSizeBytes: options.callInputSizeBytes ?? 0n,
        outputOffset: options.callOutputOffset ?? 0n,
        outputSizeBytes: options.callOutputSizeBytes ?? 0n,
        transfersValue: options.transfersValue,
        createsAccount: options.createsAccount,
        warmAccess: options.warmAccess,
      })
    case 0xf4:
    case 0xfa:
      return callDynamicGas({
        memoryCurrentBytes: options.memoryCurrentBytes ?? 0n,
        inputOffset: options.callInputOffset ?? 0n,
        inputSizeBytes: options.callInputSizeBytes ?? 0n,
        outputOffset: options.callOutputOffset ?? 0n,
        outputSizeBytes: options.callOutputSizeBytes ?? 0n,
        warmAccess: options.warmAccess,
      })
    default:
      return memoryGas
  }
}

function toNonNegativeBigInt(value: bigint | number, name: string): bigint {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new VMError('Invalid QRL gas ' + name + '=' + value)
    }
    return BigInt(value)
  }
  if (value < 0n) {
    throw new VMError('Invalid QRL gas ' + name + '=' + value.toString())
  }
  return value
}
