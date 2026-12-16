import { keccak_256, keccak_512 } from '@noble/hashes/sha3.js'
import type { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl } from '@theqrl/util'
import type { TraceListener } from './trace.ts'

import { AccessList } from './accessList.ts'
import { VMError, VMGasOverflow, VMOutOfGas, VMRevert } from './errors.ts'
import { faultOf } from './fault.ts'
import {
  CALL_CREATE_DEPTH,
  GAS,
  MAX_CODE_SIZE,
  MAX_INIT_CODE_SIZE,
  baseGas,
  childCallGas,
  codeDepositGas,
  dynamicGas,
  sLoadDynamicGas,
  sStoreDynamicGas,
} from './gas.ts'
import { Memory } from './memory.ts'
import { type ExecutionContext, Message } from './message.ts'
import { isPrecompile, runPrecompile } from './precompiles.ts'
import { type ExecutionLog, type ExecutionResult } from './result.ts'
import { Stack } from './stack.ts'
import { TransientStorage } from './transientStorage.ts'
import { Uint512 } from './uint512.ts'

// What an account costs on top of a warm one when it is not warm yet.
const COLD_ACCOUNT_ACCESS_GAS = GAS.coldAccountAccess - GAS.warmStorageRead
// Number.MAX_SAFE_INTEGER.
const MAX_SAFE_INTEGER = 0x1fffffffffffffn
// The most memory go-qrl can count in whole words of 64 bytes with 64 bits:
// 2^64 - 64.
const MAX_MEMORY_SIZE = 0xffffffffffffffc0n

export interface WarmStorageAccess {
  address: qrl.Address
  key: Uint8Array
}

export interface InterpreterOptions {
  stateManager: stateQrl.StateManager
  context: ExecutionContext
  warmedAccounts?: Iterable<qrl.Address>
  warmedStorage?: Iterable<WarmStorageAccess>
  allowUnlimitedContractSize?: boolean
  traceListener?: TraceListener
}

interface NestedCallOptions {
  kind: 'call' | 'staticcall' | 'delegatecall'
  target: qrl.Address
  gasLimit: bigint
  value: bigint
  input: Uint8Array
  isStatic: boolean
  message: Message
}

interface NestedCreateOptions {
  kind: 'create' | 'create2'
  value: bigint
  initCode: Uint8Array
  gasLimit: bigint
  salt?: Uint8Array
  message: Message
}

interface NestedCreateResult {
  address: qrl.Address
  result: ExecutionResult
}

interface GasState {
  accessList: AccessList
  originalStorage: Map<string, Uint8Array>
  transientStorage: TransientStorage
  gasRefund: bigint
}

export class Interpreter {
  private readonly stateManager: stateQrl.StateManager
  private readonly context: ExecutionContext
  private readonly gasState: GasState
  private readonly allowUnlimitedContractSize?: boolean
  private readonly traceListener?: TraceListener

  public constructor(options: InterpreterOptions & { gasState?: GasState }) {
    this.stateManager = options.stateManager
    this.context = options.context
    this.gasState = options.gasState ?? createGasState(options)
    this.allowUnlimitedContractSize = options.allowUnlimitedContractSize
    this.traceListener = options.traceListener
  }

  public async run(message: Message): Promise<ExecutionResult> {
    const stack = new Stack()
    const memory = new Memory()
    const logs: ExecutionLog[] = []
    let returnData: Uint8Array<ArrayBufferLike> = new Uint8Array(message.returnData)
    const code = message.code
    const jumpdests = collectJumpdests(code)
    let pc = 0
    let gasUsed = 0n
    // Where the instruction that is running began, for a listener that is
    // told of the step a frame fails at.
    const tellsFault = this.traceListener?.fault !== undefined
    let stepPc = -1
    let stepOpcode = 0
    let stepGasUsed = 0n
    let stepStackLength = 0
    // The gas a call hands over, until the callee has run.
    let gasHandedOver = 0n

    const gasRefundSnapshot = this.gasState.gasRefund
    const transientSnapshot = this.gasState.transientStorage.snapshot()
    const accessSnapshot = this.gasState.accessList.snapshot()
    await this.stateManager.checkpoint()
    try {
      // As in go-qrl, code that is empty is not run, so it has no step.
      if (code.length === 0) {
        await this.stateManager.commit()
        return success(
          stack,
          message.gasLimit,
          gasUsed,
          this.gasState.gasRefund,
          new Uint8Array(0),
          logs,
        )
      }

      for (;;) {
        const opcodePc = pc
        // As in go-qrl, code that runs off its end reads a STOP there, which is
        // a step like any other: it is traced and it is what ends the frame.
        const opcode = pc < code.length ? code[pc] : 0x00
        pc++
        if (tellsFault) {
          stepPc = opcodePc
          stepOpcode = opcode
          stepGasUsed = gasUsed
          stepStackLength = stack.length()
        }
        if (this.traceListener?.step !== undefined) {
          try {
            this.traceListener.step({
              pc: opcodePc,
              opcode,
              depth: message.depth,
              code,
              gasLeft: message.gasLimit - gasUsed,
              stack: () => stack.values(),
              memory: () => memory.getCopy(0, memory.length()),
            })
          } catch {
            // Tracing must never affect execution.
          }
        }
        gasUsed = consumeGas(gasUsed, message.gasLimit, baseGas(opcode))

        if (opcode >= 0x60 && opcode <= 0x9f) {
          const size = opcode - 0x5f
          stack.push(Uint512.fromBytes(readPadded(code, pc, size)))
          pc += size
          continue
        }

        if (opcode >= 0xa0 && opcode <= 0xaf) {
          stack.dup(opcode - 0x9f)
          continue
        }

        if (opcode >= 0xb0 && opcode <= 0xbf) {
          stack.swap(opcode - 0xaf)
          continue
        }

        switch (opcode) {
          case 0x00:
            await this.stateManager.commit()
            return success(
              stack,
              message.gasLimit,
              gasUsed,
              this.gasState.gasRefund,
              new Uint8Array(0),
              logs,
            )
          case 0x01:
            binary(stack, (a, b) => a.add(b))
            break
          case 0x02:
            binary(stack, (a, b) => a.mul(b))
            break
          case 0x03:
            binary(stack, (a, b) => a.sub(b))
            break
          case 0x04:
            binary(stack, (a, b) => a.div(b))
            break
          case 0x05:
            binary(stack, (a, b) => a.sdiv(b))
            break
          case 0x06:
            binary(stack, (a, b) => a.mod(b))
            break
          case 0x07:
            binary(stack, (a, b) => a.smod(b))
            break
          case 0x08:
            ternary(stack, (a, b, c) => a.addmod(b, c))
            break
          case 0x09:
            ternary(stack, (a, b, c) => a.mulmod(b, c))
            break
          case 0x0a: {
            const base = stack.pop()
            const exponent = stack.pop()
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              exponentByteLength: exponentByteLength(exponent),
            })
            stack.push(base.exp(exponent))
            break
          }
          case 0x0b: {
            const byteIndex = stack.pop()
            const value = stack.pop()
            stack.push(value.signExtend(byteIndex))
            break
          }
          case 0x10:
            binary(stack, (a, b) => a.lt(b))
            break
          case 0x11:
            binary(stack, (a, b) => a.gt(b))
            break
          case 0x12:
            binary(stack, (a, b) => a.slt(b))
            break
          case 0x13:
            binary(stack, (a, b) => a.sgt(b))
            break
          case 0x14:
            binary(stack, (a, b) => a.eq(b))
            break
          case 0x15:
            stack.push(stack.pop().isZero() ? Uint512.one() : Uint512.zero())
            break
          case 0x16:
            binary(stack, (a, b) => a.and(b))
            break
          case 0x17:
            binary(stack, (a, b) => a.or(b))
            break
          case 0x18:
            binary(stack, (a, b) => a.xor(b))
            break
          case 0x19:
            stack.push(stack.pop().not())
            break
          case 0x1a: {
            const index = stack.pop()
            const value = stack.pop()
            stack.push(value.byte(index))
            break
          }
          case 0x1b:
            binary(stack, (shift, value) => value.shl(shift))
            break
          case 0x1c:
            binary(stack, (shift, value) => value.shr(shift))
            break
          case 0x1d:
            binary(stack, (shift, value) => value.sar(shift))
            break
          case 0x1e:
            stack.replaceTop(stack.peek().clz())
            break
          case 0x20: {
            const { offset, size } = toMemoryRange(stack.pop(), stack.pop())
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              hashSizeBytes: size,
              memoryTargetBytes: memoryTarget(offset, size),
            })
            stack.push(Uint512.fromBytes(keccak_256(memory.getCopy(offset, size))))
            break
          }
          case 0x21: {
            const { offset, size } = toMemoryRange(stack.pop(), stack.pop())
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              hashSizeBytes: size,
              memoryTargetBytes: memoryTarget(offset, size),
            })
            // The 64-byte hash fills the whole word.
            stack.push(Uint512.fromBytes(keccak_512(memory.getCopy(offset, size))))
            break
          }
          case 0x30:
            pushAddress(stack, this.context.address)
            break
          case 0x31: {
            const address = qrl.Address.fromBytes(stack.pop().toBytes64())
            gasUsed = this.chargeAccountAccess(gasUsed, message.gasLimit, address)
            stack.push(Uint512.fromBigInt(await this.stateManager.getBalance(address)))
            break
          }
          case 0x32:
            pushAddress(stack, this.context.origin)
            break
          case 0x33:
            pushAddress(stack, message.caller)
            break
          case 0x34:
            stack.push(Uint512.fromBigInt(message.value))
            break
          case 0x35: {
            const offset = toDataOffset(stack.pop())
            stack.push(Uint512.fromBytes(readPadded(message.data, offset, 64)))
            break
          }
          case 0x36:
            stack.push(Uint512.fromBigInt(BigInt(message.data.length)))
            break
          case 0x37: {
            const memOffsetWord = stack.pop()
            const dataOffset = toDataOffset(stack.pop())
            const { offset: memOffset, size } = toMemoryRange(memOffsetWord, stack.pop())
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              copySizeBytes: size,
              memoryTargetBytes: memoryTarget(memOffset, size),
            })
            memory.set(memOffset, size, readPadded(message.data, dataOffset, size))
            break
          }
          case 0x38:
            stack.push(Uint512.fromBigInt(BigInt(code.length)))
            break
          case 0x39: {
            const memOffsetWord = stack.pop()
            const codeOffset = toDataOffset(stack.pop())
            const { offset: memOffset, size } = toMemoryRange(memOffsetWord, stack.pop())
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              copySizeBytes: size,
              memoryTargetBytes: memoryTarget(memOffset, size),
            })
            memory.set(memOffset, size, readPadded(code, codeOffset, size))
            break
          }
          case 0x3a:
            stack.push(Uint512.fromBigInt(this.context.gasPrice))
            break
          case 0x3b: {
            const address = qrl.Address.fromBytes(stack.pop().toBytes64())
            gasUsed = this.chargeAccountAccess(gasUsed, message.gasLimit, address)
            stack.push(Uint512.fromBigInt(BigInt(await this.stateManager.getCodeSize(address))))
            break
          }
          case 0x3c: {
            const address = qrl.Address.fromBytes(stack.pop().toBytes64())
            const memOffsetWord = stack.pop()
            const codeOffset = toDataOffset(stack.pop())
            const { offset: memOffset, size } = toMemoryRange(memOffsetWord, stack.pop())
            // As in go-qrl, an account that is not warm yet is part of what the
            // copy costs: all of it is paid at once, or none of it.
            gasUsed = consumeGas(
              gasUsed,
              message.gasLimit,
              dynamicGas(opcode, {
                copySizeBytes: size,
                memoryTargetBytes: memoryTarget(memOffset, size),
                memoryCurrentBytes: memory.length(),
              }) + this.accountAccessGas(address),
            )
            memory.set(
              memOffset,
              size,
              readPadded(await this.stateManager.getCode(address), codeOffset, size),
            )
            break
          }
          case 0x3d:
            stack.push(Uint512.fromBigInt(BigInt(returnData.length)))
            break
          case 0x3e: {
            const memOffsetWord = stack.pop()
            const dataOffsetWord = stack.pop()
            const { offset: memOffset, size } = toMemoryRange(memOffsetWord, stack.pop())
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              copySizeBytes: size,
              memoryTargetBytes: memoryTarget(memOffset, size),
            })
            // Unlike call data and code, return data cannot be read past its end.
            // As in go-qrl, that is found as the copy runs: after it is paid for.
            const dataOffset = toSafeNumber(dataOffsetWord)
            memory.set(memOffset, size, readReturnData(returnData, dataOffset, size))
            break
          }
          case 0x3f: {
            const address = qrl.Address.fromBytes(stack.pop().toBytes64())
            gasUsed = this.chargeAccountAccess(gasUsed, message.gasLimit, address)
            const account = await this.stateManager.getAccount(address)
            // The 64-byte Keccak-512 code hash, or zero for an empty account.
            stack.push(
              account === undefined || account.isEmpty()
                ? Uint512.zero()
                : Uint512.fromBytes(account.codeHash),
            )
            break
          }
          case 0x40: {
            const blockNumber = stack.pop().toBigInt()
            // Only the 256 blocks before the current one have a hash here.
            const current = this.context.blockNumber
            const oldest = current < 257n ? 0n : current - 256n
            const hash =
              blockNumber >= oldest && blockNumber < current
                ? this.context.blockHashes.get(blockNumber)
                : undefined
            // A block hash is 64 bytes: it fills the whole word.
            stack.push(hash === undefined ? Uint512.zero() : Uint512.fromBytes(hash))
            break
          }
          case 0x41:
            pushAddress(stack, this.context.coinbase)
            break
          case 0x42:
            stack.push(Uint512.fromBigInt(this.context.timestamp))
            break
          case 0x43:
            stack.push(Uint512.fromBigInt(this.context.blockNumber))
            break
          case 0x44:
            stack.push(Uint512.fromBigInt(this.context.prevRandao))
            break
          case 0x45:
            stack.push(Uint512.fromBigInt(this.context.gasLimit))
            break
          case 0x46:
            stack.push(Uint512.fromBigInt(this.context.chainId))
            break
          case 0x47:
            stack.push(Uint512.fromBigInt(await this.stateManager.getBalance(message.to)))
            break
          case 0x48:
            stack.push(Uint512.fromBigInt(this.context.baseFee))
            break
          case 0x50:
            stack.pop()
            break
          case 0x51: {
            const offset = toMemoryOffset(stack.peek(), 64)
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              memoryTargetBytes: memoryTarget(offset, 64),
            })
            stack.replaceTop(memory.getWord(offset))
            break
          }
          case 0x52: {
            const offset = toMemoryOffset(stack.pop(), 64)
            const value = stack.pop()
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              memoryTargetBytes: memoryTarget(offset, 64),
            })
            memory.setWord(offset, value)
            break
          }
          case 0x53: {
            const offset = toMemoryOffset(stack.pop(), 1)
            const value = stack.pop()
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              memoryTargetBytes: memoryTarget(offset, 1),
            })
            memory.setByte(offset, value)
            break
          }
          case 0x54: {
            const key = stack.peek().toBytes64()
            const warmAccess = this.gasState.accessList.hasSlot(message.to, key)
            gasUsed = consumeGas(gasUsed, message.gasLimit, sLoadDynamicGas(warmAccess))
            this.gasState.accessList.addSlot(message.to, key)
            stack.replaceTop(Uint512.fromBytes(await this.stateManager.getStorage(message.to, key)))
            break
          }
          case 0x55: {
            const key = stack.pop().toBytes64()
            const value = stack.pop().toBytes64()
            const warmAccess = this.gasState.accessList.hasSlot(message.to, key)
            const current = await this.stateManager.getStorage(message.to, key)
            const original = await this.getOriginalStorage(message.to, key, current)
            const { gasCost, refundDelta } = sStoreDynamicGas({
              gasRemaining: gasRemaining(message.gasLimit, gasUsed),
              currentEqualsValue: equalBytes(current, value),
              originalEqualsCurrent: equalBytes(original, current),
              originalIsEmpty: isEmptyStorageValue(original),
              currentIsEmpty: isEmptyStorageValue(current),
              valueIsEmpty: isEmptyStorageValue(value),
              originalEqualsValue: equalBytes(original, value),
              warmAccess,
            })
            gasUsed = consumeGas(gasUsed, message.gasLimit, gasCost)
            // As in go-qrl, a static frame fails as the store runs: after it
            // is paid for.
            if (message.isStatic) {
              throw new VMError('QRL static execution cannot write storage')
            }
            this.gasState.accessList.addSlot(message.to, key)
            this.gasState.gasRefund += refundDelta
            await this.stateManager.putStorage(message.to, key, value)
            break
          }
          case 0x56: {
            const dest = toSafeNumber(stack.pop())
            assertJumpdest(jumpdests, dest)
            pc = dest
            break
          }
          case 0x57: {
            const destWord = stack.pop()
            const condition = stack.pop()
            if (!condition.isZero()) {
              // The destination only has to be valid when the jump is taken.
              const dest = toSafeNumber(destWord)
              assertJumpdest(jumpdests, dest)
              pc = dest
            }
            break
          }
          case 0x58:
            stack.push(Uint512.fromBigInt(BigInt(opcodePc)))
            break
          case 0x59:
            stack.push(Uint512.fromBigInt(BigInt(memory.length())))
            break
          case 0x5a:
            stack.push(Uint512.fromBigInt(message.gasLimit - gasUsed))
            break
          case 0x5b:
            break
          case 0x5c: {
            const key = stack.peek().toBytes64()
            stack.replaceTop(Uint512.fromBytes(this.gasState.transientStorage.get(message.to, key)))
            break
          }
          case 0x5d: {
            if (message.isStatic) {
              throw new VMError('QRL static execution cannot write transient storage')
            }
            const key = stack.pop().toBytes64()
            const value = stack.pop().toBytes64()
            this.gasState.transientStorage.put(message.to, key, value)
            break
          }
          case 0x5e: {
            const dst = stack.pop().toBigInt()
            const src = stack.pop().toBigInt()
            const sizeBytes = stack.pop().toBigInt()
            if (sizeBytes === 0n) {
              // An empty copy touches no memory, whatever its offsets are.
              break
            }
            if (sizeBytes > MAX_SAFE_INTEGER || dst > MAX_SAFE_INTEGER || src > MAX_SAFE_INTEGER) {
              // As in go-qrl, the copy needs memory as far as the further of
              // its two ranges.
              throw memoryRangeError(dst > src ? dst : src, sizeBytes)
            }
            const size = Number(sizeBytes)
            const dstOffset = Number(dst)
            const srcOffset = Number(src)
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              copySizeBytes: size,
              memoryTargetBytes: memoryTarget(Math.max(dstOffset, srcOffset), size),
            })
            // getCopy returns a copy, so overlapping ranges are safe.
            memory.set(dstOffset, size, memory.getCopy(srcOffset, size))
            break
          }
          case 0x5f:
            stack.push(Uint512.zero())
            break
          case 0xc0:
          case 0xc1:
          case 0xc2:
          case 0xc3:
          case 0xc4: {
            const topicCount = opcode - 0xc0
            const logRecord = popLog(stack, topicCount, message.to)
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              logDataSizeBytes: logRecord.dataSize,
              logTopicCount: topicCount,
              memoryTargetBytes: memoryTarget(logRecord.offset, logRecord.dataSize),
            })
            // As in go-qrl, a static frame fails as the log is made: after it
            // is paid for.
            if (message.isStatic) {
              throw new VMError('QRL static execution cannot emit logs')
            }
            logs.push({
              address: logRecord.address,
              topics: logRecord.topics,
              data: memory.getCopy(logRecord.offset, logRecord.dataSize),
            })
            break
          }
          case 0xf0: {
            const args = popCreateArgs(stack)
            assertInitCodeSize(args.size)
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              initCodeSizeBytes: args.size,
              memoryTargetBytes: memoryTarget(args.offset, args.size),
            })
            const childGasLimit = childCallGas(
              gasRemaining(message.gasLimit, gasUsed),
              0n,
              message.gasLimit,
            )
            const create = await this.runNestedCreate({
              kind: 'create',
              value: args.value,
              initCode: memory.getCopy(args.offset, args.size),
              gasLimit: childGasLimit,
              message,
            })
            gasUsed = consumeGas(gasUsed, message.gasLimit, create.result.gasUsed)
            if (create.result.exceptionError === undefined) {
              returnData = new Uint8Array(0)
              pushAddress(stack, create.address)
            } else {
              returnData = create.result.returnValue
              stack.push(Uint512.zero())
            }
            break
          }
          case 0xf1: {
            const args = popCallArgs(stack)
            const warmAccess = this.isWarmAccount(args.target)
            const callGasCost = dynamicGas(opcode, {
              memoryCurrentBytes: memory.length(),
              callInputOffset: args.inOffset,
              callInputSizeBytes: args.inSize,
              callOutputOffset: args.outOffset,
              callOutputSizeBytes: args.outSize,
              transfersValue: args.value !== 0n,
              createsAccount: args.value !== 0n && (await this.isEmptyAccount(args.target)),
              warmAccess,
            })
            const forwardedGas = childCallGas(
              gasRemaining(message.gasLimit, gasUsed),
              callGasCost,
              args.gasLimit,
              warmAccess ? 0n : COLD_ACCOUNT_ACCESS_GAS,
            )
            // A transfer of value gives the callee a stipend on top of the gas
            // the caller forwards and pays for.
            const stipend = args.value !== 0n ? GAS.callStipend : 0n
            gasUsed = consumeGas(gasUsed, message.gasLimit, callGasCost)
            expandCallMemory(memory, args)
            this.markWarmAccount(args.target)
            // go-qrl counts the gas a call hands over as part of what the call
            // costs, which a trace has of a call that fails before its callee
            // runs: one that sends value from a static frame.
            gasHandedOver = forwardedGas
            const result = await this.runNestedCall({
              kind: 'call',
              target: args.target,
              gasLimit: forwardedGas + stipend,
              value: args.value,
              input: memory.getCopy(args.inOffset, args.inSize),
              isStatic: message.isStatic,
              message,
            })
            gasHandedOver = 0n
            // The caller gets back all the callee left, of the stipend too.
            gasUsed += forwardedGas - result.gasRemaining
            returnData = copyCallReturnData(memory, args.outOffset, args.outSize, result)
            if (result.exceptionError === undefined) {
              logs.push(...(result.logs ?? []).map(copyExecutionLog))
            }
            stack.push(result.exceptionError === undefined ? Uint512.one() : Uint512.zero())
            break
          }
          case 0xf4: {
            const args = popStaticCallArgs(stack)
            const warmAccess = this.isWarmAccount(args.target)
            const callGasCost = dynamicGas(opcode, {
              memoryCurrentBytes: memory.length(),
              callInputOffset: args.inOffset,
              callInputSizeBytes: args.inSize,
              callOutputOffset: args.outOffset,
              callOutputSizeBytes: args.outSize,
              warmAccess,
            })
            const childGasLimit = childCallGas(
              gasRemaining(message.gasLimit, gasUsed),
              callGasCost,
              args.gasLimit,
              warmAccess ? 0n : COLD_ACCOUNT_ACCESS_GAS,
            )
            gasUsed = consumeGas(gasUsed, message.gasLimit, callGasCost)
            expandCallMemory(memory, args)
            this.markWarmAccount(args.target)
            const result = await this.runNestedCall({
              kind: 'delegatecall',
              target: args.target,
              gasLimit: childGasLimit,
              value: message.value,
              input: memory.getCopy(args.inOffset, args.inSize),
              isStatic: message.isStatic,
              message,
            })
            gasUsed = consumeGas(gasUsed, message.gasLimit, result.gasUsed)
            returnData = copyCallReturnData(memory, args.outOffset, args.outSize, result)
            if (result.exceptionError === undefined) {
              logs.push(...(result.logs ?? []).map(copyExecutionLog))
            }
            stack.push(result.exceptionError === undefined ? Uint512.one() : Uint512.zero())
            break
          }
          case 0xf5: {
            const args = popCreate2Args(stack)
            assertInitCodeSize(args.size)
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              initCodeSizeBytes: args.size,
              memoryTargetBytes: memoryTarget(args.offset, args.size),
            })
            const childGasLimit = childCallGas(
              gasRemaining(message.gasLimit, gasUsed),
              0n,
              message.gasLimit,
            )
            const create = await this.runNestedCreate({
              kind: 'create2',
              value: args.value,
              initCode: memory.getCopy(args.offset, args.size),
              gasLimit: childGasLimit,
              salt: args.salt,
              message,
            })
            gasUsed = consumeGas(gasUsed, message.gasLimit, create.result.gasUsed)
            if (create.result.exceptionError === undefined) {
              returnData = new Uint8Array(0)
              pushAddress(stack, create.address)
            } else {
              returnData = create.result.returnValue
              stack.push(Uint512.zero())
            }
            break
          }
          case 0xfa: {
            const args = popStaticCallArgs(stack)
            const warmAccess = this.isWarmAccount(args.target)
            const callGasCost = dynamicGas(opcode, {
              memoryCurrentBytes: memory.length(),
              callInputOffset: args.inOffset,
              callInputSizeBytes: args.inSize,
              callOutputOffset: args.outOffset,
              callOutputSizeBytes: args.outSize,
              warmAccess,
            })
            const childGasLimit = childCallGas(
              gasRemaining(message.gasLimit, gasUsed),
              callGasCost,
              args.gasLimit,
              warmAccess ? 0n : COLD_ACCOUNT_ACCESS_GAS,
            )
            gasUsed = consumeGas(gasUsed, message.gasLimit, callGasCost)
            expandCallMemory(memory, args)
            this.markWarmAccount(args.target)
            const result = await this.runNestedCall({
              kind: 'staticcall',
              target: args.target,
              gasLimit: childGasLimit,
              value: 0n,
              input: memory.getCopy(args.inOffset, args.inSize),
              isStatic: true,
              message,
            })
            gasUsed = consumeGas(gasUsed, message.gasLimit, result.gasUsed)
            returnData = copyCallReturnData(memory, args.outOffset, args.outSize, result)
            if (result.exceptionError === undefined) {
              logs.push(...(result.logs ?? []).map(copyExecutionLog))
            }
            stack.push(result.exceptionError === undefined ? Uint512.one() : Uint512.zero())
            break
          }
          case 0xf3: {
            const { offset, size } = toMemoryRange(stack.pop(), stack.pop())
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              memoryTargetBytes: memoryTarget(offset, size),
            })
            const returnValue = memory.getCopy(offset, size)
            await this.stateManager.commit()
            return success(
              stack,
              message.gasLimit,
              gasUsed,
              this.gasState.gasRefund,
              new Uint8Array(returnValue),
              logs,
            )
          }
          case 0xfd: {
            const { offset, size } = toMemoryRange(stack.pop(), stack.pop())
            gasUsed = chargeDynamicGas(gasUsed, message.gasLimit, opcode, memory, {
              memoryTargetBytes: memoryTarget(offset, size),
            })
            throw new VMRevert(memory.getCopy(offset, size))
          }
          case 0xfe:
            throw new VMError('QRL invalid opcode')
          default:
            throw new VMError(`Unsupported QRL opcode=0x${opcode.toString(16).padStart(2, '0')}`)
        }
      }
    } catch (error) {
      await this.stateManager.revert()
      this.gasState.gasRefund = gasRefundSnapshot
      this.gasState.transientStorage.revertTo(transientSnapshot)
      this.gasState.accessList.revertTo(accessSnapshot)
      const exceptionError =
        error instanceof VMError ? error : new VMError((error as Error).message)
      const reverted = error instanceof VMRevert
      if (this.traceListener?.fault !== undefined && !reverted && stepPc !== -1) {
        try {
          this.traceListener.fault({
            pc: stepPc,
            opcode: stepOpcode,
            depth: message.depth,
            ...faultOf({
              opcode: stepOpcode,
              error: exceptionError,
              gasLeft: message.gasLimit - stepGasUsed,
              gasPaid: gasUsed - stepGasUsed,
              gasHandedOver,
              stackLength: stepStackLength,
            }),
          })
        } catch {
          // Tracing must never affect execution.
        }
      }
      return {
        returnValue: reverted ? error.returnValue : new Uint8Array(0),
        gasUsed: reverted ? gasUsed : message.gasLimit,
        gasRemaining: reverted ? gasRemaining(message.gasLimit, gasUsed) : 0n,
        gasRefund: reverted ? this.gasState.gasRefund : 0n,
        exceptionError,
        stack,
      }
    }
  }

  private chargeAccountAccess(gasUsed: bigint, gasLimit: bigint, address: qrl.Address): bigint {
    const cost = this.accountAccessGas(address)
    return cost === 0n ? gasUsed : consumeGas(gasUsed, gasLimit, cost)
  }

  // What an account costs on top when it is not warm yet, which it then is.
  private accountAccessGas(address: qrl.Address): bigint {
    const warmAccess = this.isWarmAccount(address)
    this.markWarmAccount(address)
    return warmAccess ? 0n : COLD_ACCOUNT_ACCESS_GAS
  }

  private isWarmAccount(address: qrl.Address): boolean {
    return this.gasState.accessList.hasAccount(address)
  }

  private markWarmAccount(address: qrl.Address): void {
    this.gasState.accessList.addAccount(address)
  }

  private async isEmptyAccount(address: qrl.Address): Promise<boolean> {
    return (
      (await this.stateManager.getNonce(address)) === 0n &&
      (await this.stateManager.getBalance(address)) === 0n &&
      (await this.stateManager.getCodeSize(address)) === 0
    )
  }

  private async getOriginalStorage(
    address: qrl.Address,
    key: Uint8Array,
    current: Uint8Array,
  ): Promise<Uint8Array> {
    const accessKey = storageAccessKey(address, key)
    const cached = this.gasState.originalStorage.get(accessKey)
    if (cached !== undefined) {
      return new Uint8Array(cached)
    }
    const original = new Uint8Array(current ?? (await this.stateManager.getStorage(address, key)))
    this.gasState.originalStorage.set(accessKey, original)
    return new Uint8Array(original)
  }

  private async runNestedCreate(options: NestedCreateOptions): Promise<NestedCreateResult> {
    const listener = this.traceListener
    if (listener?.enterFrame !== undefined) {
      try {
        listener.enterFrame({
          kind: options.kind,
          depth: options.message.depth + 1,
          from: this.context.address,
          input: options.initCode,
          value: options.value,
          gasLimit: options.gasLimit,
        })
      } catch {
        // Tracing must never affect execution.
      }
    }
    let nested: NestedCreateResult
    try {
      nested = await this.runNestedCreateInner(options)
    } catch (error) {
      // Preflight throws (e.g. CREATE inside a static frame) must still
      // close the frame so trace trees stay balanced.
      if (listener?.exitFrame !== undefined) {
        try {
          listener.exitFrame({
            returnValue: new Uint8Array(0),
            gasUsed: options.gasLimit,
            exceptionError:
              error instanceof VMError ? error : new VMError((error as Error).message),
          })
        } catch {
          // Tracing must never affect execution.
        }
      }
      throw error
    }
    if (listener?.exitFrame !== undefined) {
      try {
        listener.exitFrame({
          returnValue: nested.result.returnValue,
          gasUsed: nested.result.gasUsed,
          exceptionError: nested.result.exceptionError,
          createdAddress: nested.address,
        })
      } catch {
        // Tracing must never affect execution.
      }
    }
    return nested
  }

  private async runNestedCreateInner(options: NestedCreateOptions): Promise<NestedCreateResult> {
    // A static frame fails on the attempt, whatever would become of it.
    if (options.message.isStatic) {
      throw new VMError('QRL static execution cannot create contracts')
    }
    if (options.message.depth >= CALL_CREATE_DEPTH) {
      return nestedCreateError(
        qrl.Address.zero(),
        options.gasLimit,
        'QRL call/create depth exceeded',
      )
    }

    const creator = options.message.to
    const address =
      options.kind === 'create'
        ? qrl.createContractAddress(creator, await this.stateManager.getNonce(creator))
        : qrl.createContractAddress2(creator, options.salt!, keccak_512(options.initCode))
    const context: ExecutionContext = {
      ...this.context,
      caller: creator,
      address,
    }

    if (options.value !== 0n && (await this.stateManager.getBalance(creator)) < options.value) {
      return nestedCreateError(address, options.gasLimit, 'QRL account balance underflow')
    }

    await this.stateManager.incrementNonce(creator)
    // The address stays warm for the creating frame even when the creation
    // fails.
    this.markWarmAccount(address)
    if (
      (await this.stateManager.getNonce(address)) !== 0n ||
      (await this.stateManager.getCodeSize(address)) !== 0
    ) {
      return nestedCreateFailure(address, options.gasLimit, 'QRL contract address collision')
    }

    const gasRefundSnapshot = this.gasState.gasRefund
    const transientSnapshot = this.gasState.transientStorage.snapshot()
    const accessSnapshot = this.gasState.accessList.snapshot()
    await this.stateManager.checkpoint()
    try {
      await this.stateManager.setNonce(address, 1n)
      if (options.value !== 0n) {
        await this.stateManager.subBalance(creator, options.value)
        await this.stateManager.addBalance(address, options.value)
      }

      const result = await new Interpreter({
        stateManager: this.stateManager,
        context,
        gasState: this.gasState,
        allowUnlimitedContractSize: this.allowUnlimitedContractSize,
        traceListener: this.traceListener,
      }).run(
        new Message({
          caller: creator,
          to: address,
          value: options.value,
          data: new Uint8Array(0),
          code: options.initCode,
          gasLimit: options.gasLimit,
          depth: options.message.depth + 1,
          isStatic: false,
        }),
      )

      if (result.exceptionError !== undefined) {
        await this.stateManager.revert()
        this.gasState.gasRefund = gasRefundSnapshot
        this.gasState.transientStorage.revertTo(transientSnapshot)
        this.gasState.accessList.revertTo(accessSnapshot)
        return { address, result }
      }

      if (this.allowUnlimitedContractSize !== true && !isValidDeployedCode(result.returnValue)) {
        await this.stateManager.revert()
        this.gasState.gasRefund = gasRefundSnapshot
        this.gasState.transientStorage.revertTo(transientSnapshot)
        this.gasState.accessList.revertTo(accessSnapshot)
        return nestedCreateFailure(address, options.gasLimit, 'QRL invalid deployed code')
      }

      // A creation that cannot pay for storing its code fails and loses its
      // gas.
      const depositGas = codeDepositGas(result.returnValue.length)
      if (result.gasRemaining < depositGas) {
        await this.stateManager.revert()
        this.gasState.gasRefund = gasRefundSnapshot
        this.gasState.transientStorage.revertTo(transientSnapshot)
        this.gasState.accessList.revertTo(accessSnapshot)
        return nestedCreateFailure(
          address,
          options.gasLimit,
          'QRL contract creation code storage out of gas',
        )
      }

      await this.stateManager.putCode(address, result.returnValue)
      await this.stateManager.commit()
      return {
        address,
        result: {
          ...result,
          gasUsed: result.gasUsed + depositGas,
          gasRemaining: result.gasRemaining - depositGas,
        },
      }
    } catch (error) {
      await this.stateManager.revert()
      this.gasState.gasRefund = gasRefundSnapshot
      this.gasState.transientStorage.revertTo(transientSnapshot)
      this.gasState.accessList.revertTo(accessSnapshot)
      return {
        address,
        result: {
          returnValue: new Uint8Array(0),
          gasUsed: options.gasLimit,
          gasRemaining: 0n,
          gasRefund: 0n,
          exceptionError: error instanceof VMError ? error : new VMError((error as Error).message),
        },
      }
    }
  }

  private async runNestedCall(options: NestedCallOptions): Promise<ExecutionResult> {
    const listener = this.traceListener
    if (listener?.enterFrame !== undefined) {
      try {
        listener.enterFrame({
          kind: options.kind,
          depth: options.message.depth + 1,
          from: this.context.address,
          target: options.target,
          input: options.input,
          value: options.value,
          gasLimit: options.gasLimit,
        })
      } catch {
        // Tracing must never affect execution.
      }
    }
    let result: ExecutionResult
    try {
      result = await this.runNestedCallInner(options)
    } catch (error) {
      // Preflight throws (e.g. value transfer inside a static frame) must
      // still close the frame so trace trees stay balanced.
      if (listener?.exitFrame !== undefined) {
        try {
          listener.exitFrame({
            returnValue: new Uint8Array(0),
            gasUsed: options.gasLimit,
            exceptionError:
              error instanceof VMError ? error : new VMError((error as Error).message),
          })
        } catch {
          // Tracing must never affect execution.
        }
      }
      throw error
    }
    if (listener?.exitFrame !== undefined) {
      try {
        listener.exitFrame({
          returnValue: result.returnValue,
          gasUsed: result.gasUsed,
          exceptionError: result.exceptionError,
        })
      } catch {
        // Tracing must never affect execution.
      }
    }
    return result
  }

  private async runNestedCallInner(options: NestedCallOptions): Promise<ExecutionResult> {
    // A static frame fails on the attempt, whatever would become of it.
    if (options.kind === 'call' && options.isStatic && options.value !== 0n) {
      throw new VMError('QRL static execution cannot transfer value')
    }
    if (options.message.depth >= CALL_CREATE_DEPTH) {
      return nestedCallError(
        options.gasLimit,
        'QRL call/create depth exceeded',
        this.gasState.gasRefund,
      )
    }
    // A call the caller cannot fund does not run, and keeps its gas.
    if (
      options.kind === 'call' &&
      options.value !== 0n &&
      (await this.stateManager.getBalance(options.message.to)) < options.value
    ) {
      return nestedCallError(
        options.gasLimit,
        'QRL account balance underflow',
        this.gasState.gasRefund,
      )
    }

    const isDelegateCall = options.kind === 'delegatecall'
    const address = isDelegateCall ? options.message.to : options.target
    const caller = isDelegateCall ? options.message.caller : options.message.to
    const context: ExecutionContext = {
      ...this.context,
      caller,
      address,
    }

    const gasRefundSnapshot = this.gasState.gasRefund
    const transientSnapshot = this.gasState.transientStorage.snapshot()
    const accessSnapshot = this.gasState.accessList.snapshot()
    await this.stateManager.checkpoint()
    try {
      if (options.kind === 'call') {
        await this.stateManager.subBalance(options.message.to, options.value)
        await this.stateManager.addBalance(options.target, options.value)
      } else if (options.kind === 'staticcall') {
        // As in go-qrl, a static call touches the account it is made to.
        await this.stateManager.touchAccount(options.target)
      }

      if (isPrecompile(options.target)) {
        if (this.traceListener?.precompile !== undefined) {
          try {
            this.traceListener.precompile({
              depth: options.message.depth + 1,
              address: options.target,
            })
          } catch {
            // Tracing must never affect execution.
          }
        }
        const result = runPrecompile(
          options.target,
          options.input,
          options.gasLimit,
          this.gasState.gasRefund,
        )
        if (result.exceptionError !== undefined) {
          await this.stateManager.revert()
          this.gasState.gasRefund = gasRefundSnapshot
          this.gasState.transientStorage.revertTo(transientSnapshot)
          this.gasState.accessList.revertTo(accessSnapshot)
          return result
        }

        await this.stateManager.commit()
        return result
      }

      const code = await this.stateManager.getCode(options.target)
      const result = await new Interpreter({
        stateManager: this.stateManager,
        context,
        gasState: this.gasState,
        allowUnlimitedContractSize: this.allowUnlimitedContractSize,
        traceListener: this.traceListener,
      }).run(
        new Message({
          caller,
          to: address,
          value: options.value,
          data: options.input,
          code,
          gasLimit: options.gasLimit,
          depth: options.message.depth + 1,
          isStatic: options.isStatic,
        }),
      )

      if (result.exceptionError !== undefined) {
        await this.stateManager.revert()
        this.gasState.gasRefund = gasRefundSnapshot
        this.gasState.transientStorage.revertTo(transientSnapshot)
        this.gasState.accessList.revertTo(accessSnapshot)
        return result
      }

      await this.stateManager.commit()
      return result
    } catch (error) {
      await this.stateManager.revert()
      this.gasState.gasRefund = gasRefundSnapshot
      this.gasState.transientStorage.revertTo(transientSnapshot)
      this.gasState.accessList.revertTo(accessSnapshot)
      return {
        returnValue: new Uint8Array(0),
        gasUsed: options.gasLimit,
        gasRemaining: 0n,
        gasRefund: 0n,
        exceptionError: error instanceof VMError ? error : new VMError((error as Error).message),
      }
    }
  }
}

function createGasState(options: InterpreterOptions): GasState {
  const accessList = new AccessList()
  for (const address of options.warmedAccounts ?? []) {
    accessList.addAccount(address)
  }
  for (const access of options.warmedStorage ?? []) {
    accessList.addSlot(access.address, access.key)
  }

  return {
    accessList,
    originalStorage: new Map(),
    transientStorage: new TransientStorage(),
    gasRefund: 0n,
  }
}

function nestedCallError(gasLimit: bigint, message: string, gasRefund: bigint): ExecutionResult {
  return {
    returnValue: new Uint8Array(0),
    gasUsed: 0n,
    gasRemaining: gasLimit,
    gasRefund,
    exceptionError: new VMError(message),
  }
}

function nestedCreateError(
  address: qrl.Address,
  gasLimit: bigint,
  message: string,
): NestedCreateResult {
  return {
    address,
    result: {
      returnValue: new Uint8Array(0),
      gasUsed: 0n,
      gasRemaining: gasLimit,
      gasRefund: 0n,
      exceptionError: new VMError(message),
    },
  }
}

// A creation that fails for another reason than a revert of its init code
// loses the gas it was given.
function nestedCreateFailure(
  address: qrl.Address,
  gasLimit: bigint,
  message: string,
): NestedCreateResult {
  return {
    address,
    result: {
      returnValue: new Uint8Array(0),
      gasUsed: gasLimit,
      gasRemaining: 0n,
      gasRefund: 0n,
      exceptionError: new VMError(message),
    },
  }
}

function success(
  stack: Stack,
  gasLimit: bigint,
  gasUsed: bigint,
  gasRefund: bigint,
  returnValue = new Uint8Array(0),
  logs: readonly ExecutionLog[] = [],
): ExecutionResult {
  return {
    returnValue,
    gasUsed,
    gasRemaining: gasRemaining(gasLimit, gasUsed),
    gasRefund,
    stack,
    logs: logs.map(copyExecutionLog),
  }
}

function isValidDeployedCode(code: Uint8Array): boolean {
  return code.length <= MAX_CODE_SIZE && code[0] !== 0xef
}

function storageAccessKey(address: qrl.Address, key: Uint8Array): string {
  return address.toHex() + ':' + bytesToHex(key)
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) {
      return false
    }
  }
  return true
}

function isEmptyStorageValue(value: Uint8Array): boolean {
  return value.every((byte) => byte === 0)
}

function chargeDynamicGas(
  gasUsed: bigint,
  gasLimit: bigint,
  opcode: number,
  memory: Memory,
  options: Parameters<typeof dynamicGas>[1],
): bigint {
  return consumeGas(
    gasUsed,
    gasLimit,
    dynamicGas(opcode, {
      ...options,
      memoryCurrentBytes: memory.length(),
    }),
  )
}

function consumeGas(gasUsed: bigint, gasLimit: bigint, gasCost: bigint): bigint {
  const nextGasUsed = gasUsed + gasCost
  if (nextGasUsed > gasLimit) {
    throw new VMOutOfGas(gasCost)
  }
  return nextGasUsed
}

function gasRemaining(gasLimit: bigint, gasUsed: bigint): bigint {
  return gasUsed > gasLimit ? 0n : gasLimit - gasUsed
}

function memoryTarget(offset: number, size: number): bigint {
  if (size === 0) {
    return 0n
  }
  return BigInt(offset) + BigInt(size)
}

function exponentByteLength(exponent: Uint512): number {
  const bytes = exponent.toBytes64()
  const firstNonZero = bytes.findIndex((byte) => byte !== 0)
  return firstNonZero === -1 ? 0 : bytes.length - firstNonZero
}

function binary(stack: Stack, op: (a: Uint512, b: Uint512) => Uint512): void {
  const a = stack.pop()
  const b = stack.pop()
  stack.push(op(a, b))
}

function ternary(stack: Stack, op: (a: Uint512, b: Uint512, c: Uint512) => Uint512): void {
  const a = stack.pop()
  const b = stack.pop()
  const c = stack.pop()
  stack.push(op(a, b, c))
}

// Init code over the limit fails the creating frame, not only the creation.
function assertInitCodeSize(size: number): void {
  if (size > MAX_INIT_CODE_SIZE) {
    // go-qrl finds this as it works out the cost, and fails for lack of gas.
    throw new VMOutOfGas(0n, 'QRL init code size exceeds limit')
  }
}

function popCreateArgs(stack: Stack): {
  value: bigint
  offset: number
  size: number
} {
  return {
    value: stack.pop().toBigInt(),
    ...toMemoryRange(stack.pop(), stack.pop()),
  }
}

function popCreate2Args(stack: Stack): {
  value: bigint
  offset: number
  size: number
  salt: Uint8Array
} {
  return {
    value: stack.pop().toBigInt(),
    ...toMemoryRange(stack.pop(), stack.pop()),
    salt: stack.pop().toBytes64(),
  }
}

function popCallArgs(stack: Stack): {
  gasLimit: bigint
  target: qrl.Address
  value: bigint
  inOffset: number
  inSize: number
  outOffset: number
  outSize: number
} {
  const gasLimit = stack.pop().toBigInt()
  const target = qrl.Address.fromBytes(stack.pop().toBytes64())
  const value = stack.pop().toBigInt()
  const { input, output } = popCallMemory(stack)
  return {
    gasLimit,
    target,
    value,
    inOffset: input.offset,
    inSize: input.size,
    outOffset: output.offset,
    outSize: output.size,
  }
}

function popStaticCallArgs(stack: Stack): {
  gasLimit: bigint
  target: qrl.Address
  inOffset: number
  inSize: number
  outOffset: number
  outSize: number
} {
  const gasLimit = stack.pop().toBigInt()
  const target = qrl.Address.fromBytes(stack.pop().toBytes64())
  const { input, output } = popCallMemory(stack)
  return {
    gasLimit,
    target,
    inOffset: input.offset,
    inSize: input.size,
    outOffset: output.offset,
    outSize: output.size,
  }
}

// The memory a call reads its input from and writes its output to. As in
// go-qrl, a range that 64 bits cannot hold fails the call as such, though the
// other range be one that is only too much to pay for.
function popCallMemory(stack: Stack): {
  input: { offset: number; size: number }
  output: { offset: number; size: number }
} {
  const inOffset = stack.pop()
  const inSize = stack.pop()
  const outOffset = stack.pop()
  const outSize = stack.pop()
  let input: { offset: number; size: number }
  try {
    input = toMemoryRange(inOffset, inSize)
  } catch (error) {
    if (error instanceof VMOutOfGas && memoryOverflows(outOffset.toBigInt(), outSize.toBigInt())) {
      throw memoryRangeError(outOffset.toBigInt(), outSize.toBigInt())
    }
    throw error
  }
  return { input, output: toMemoryRange(outOffset, outSize) }
}

// The output region is part of memory even when the callee returns less
// than fills it.
function expandCallMemory(
  memory: Memory,
  args: { inOffset: number; inSize: number; outOffset: number; outSize: number },
): void {
  const input = memoryTarget(args.inOffset, args.inSize)
  const output = memoryTarget(args.outOffset, args.outSize)
  memory.resize(Number(input > output ? input : output))
}

function copyCallReturnData(
  memory: Memory,
  outOffset: number,
  outSize: number,
  result: ExecutionResult,
): Uint8Array {
  const returnData = new Uint8Array(result.returnValue)
  const copySize = Math.min(outSize, returnData.length)
  if (copySize > 0) {
    memory.set(outOffset, copySize, returnData.subarray(0, copySize))
  }
  return returnData
}

function popLog(
  stack: Stack,
  topicCount: number,
  address: qrl.Address,
): ExecutionLog & { offset: number; dataSize: number } {
  const { offset, size: dataSize } = toMemoryRange(stack.pop(), stack.pop())
  const topics: Uint8Array[] = []
  for (let i = 0; i < topicCount; i++) {
    topics.push(stack.pop().toBytes64())
  }
  return {
    address: qrl.Address.fromBytes(address.toBytes()),
    topics,
    data: new Uint8Array(0),
    offset,
    dataSize,
  }
}

function copyExecutionLog(log: ExecutionLog): ExecutionLog {
  return {
    address: qrl.Address.fromBytes(log.address.toBytes()),
    topics: log.topics.map((topic) => new Uint8Array(topic)),
    data: new Uint8Array(log.data),
  }
}

function pushAddress(stack: Stack, address: qrl.Address): void {
  stack.push(Uint512.fromBytes(address.toBytes()))
}

function toSafeNumber(value: Uint512): number {
  const bigint = value.toBigInt()
  if (bigint > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new VMError(`QRL value exceeds safe JS integer=${bigint.toString()}`)
  }
  return Number(bigint)
}

// A range of memory, from its offset and size on the stack. An empty range
// touches no memory, so its offset can be any word.
function toMemoryRange(offset: Uint512, size: Uint512): { offset: number; size: number } {
  const sizeBytes = size.toBigInt()
  if (sizeBytes === 0n) {
    return { offset: 0, size: 0 }
  }
  const offsetBytes = offset.toBigInt()
  if (sizeBytes > MAX_SAFE_INTEGER || offsetBytes > MAX_SAFE_INTEGER) {
    throw memoryRangeError(offsetBytes, sizeBytes)
  }
  return { offset: Number(offsetBytes), size: Number(sizeBytes) }
}

// Where in memory a range of a fixed size begins.
function toMemoryOffset(offset: Uint512, size: number): number {
  const offsetBytes = offset.toBigInt()
  if (offsetBytes > MAX_SAFE_INTEGER) {
    throw memoryRangeError(offsetBytes, BigInt(size))
  }
  return Number(offsetBytes)
}

// A range of memory that is too far or too long to count here. go-qrl fails
// on it before the instruction runs: with an overflow if 64 bits cannot hold
// the size the memory would have in whole words, and else for lack of gas,
// since it cannot cost that much memory.
function memoryRangeError(offset: bigint, size: bigint): VMError {
  const unsafe = size > MAX_SAFE_INTEGER ? size : offset
  const message = `QRL value exceeds safe JS integer=${unsafe.toString()}`
  return memoryOverflows(offset, size) ? new VMGasOverflow(message) : new VMOutOfGas(0n, message)
}

// Whether 64 bits cannot hold the size memory would have, in whole words, to
// take in a range. An empty range needs no memory.
function memoryOverflows(offset: bigint, size: bigint): boolean {
  return size !== 0n && offset + size > MAX_MEMORY_SIZE
}

// An offset into call data or code, which read as zeros past their end
// however far the offset lies beyond it.
function toDataOffset(value: Uint512): number {
  const offset = value.toBigInt()
  return offset > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(offset)
}

function readPadded(source: Uint8Array, offset: number, size: number): Uint8Array {
  const out = new Uint8Array(size)
  if (offset < source.length) {
    out.set(source.subarray(offset, offset + size))
  }
  return out
}

function readReturnData(
  source: Uint8Array<ArrayBufferLike>,
  offset: number,
  size: number,
): Uint8Array {
  if (offset + size > source.length) {
    throw new VMError(
      `QRL return data copy out of bounds offset=${offset} size=${size} length=${source.length}`,
    )
  }
  return new Uint8Array(source.subarray(offset, offset + size))
}

function collectJumpdests(code: Uint8Array): Set<number> {
  const jumpdests = new Set<number>()
  for (let pc = 0; pc < code.length; pc++) {
    const opcode = code[pc]
    if (opcode === 0x5b) {
      jumpdests.add(pc)
    } else if (opcode >= 0x60 && opcode <= 0x9f) {
      pc += opcode - 0x5f
    }
  }
  return jumpdests
}

function assertJumpdest(jumpdests: Set<number>, dest: number): void {
  if (!jumpdests.has(dest)) {
    throw new VMError(`Invalid QRL jump destination=${dest}`)
  }
}
