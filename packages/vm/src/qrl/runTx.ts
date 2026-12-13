import { qrl as qrvmQrl } from '@theqrl/qrvm'
import type { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as txQrl } from '@theqrl/tx'
import { qrl } from '@theqrl/util'

import { createContractAddress } from './address.ts'
import { type NormalizedRunTxContext, type RunTxContext } from './context.ts'
import { runTxError } from './errors.ts'

import type { RunTxResult } from './result.ts'

export interface RunTxOptions {
  tx: txQrl.DynamicFeeTransaction
  stateManager: stateQrl.StateManager
  qrvm?: qrvmQrl.QRVM
  /**
   * The sender of the transaction. Given, the signature of the transaction
   * is not looked at. Without it the sender is derived from the signature
   * as go-qrl does, and a transaction without a signature of its own is
   * refused.
   */
  sender?: qrl.Address
  /** Derives the sender in place of the signer of go-qrl for the chain of the context. */
  signer?: txQrl.Signer
  context?: RunTxContext
  skipBalance?: boolean
  skipNonce?: boolean
  /**
   * The gas the transactions before this one have used in its block. Given,
   * the gas limit of the transaction has to fit in the gas the block has
   * left, of the gas limit in the context, as go-qrl has it.
   */
  blockGasUsed?: bigint
}

const MAX_FEE_PER_GAS = (1n << 256n) - 1n
const MAX_NONCE = (1n << 64n) - 1n

export async function runTx(options: RunTxOptions): Promise<RunTxResult> {
  const { tx, stateManager } = options
  const context = normalizeContext(options.context)

  // go-qrl finds a transaction of another chain when it derives its sender,
  // before it checks anything else.
  validateChainId(tx, context)
  const sender = await resolveSender(options, context)

  // The checks are made in the order go-qrl makes them: a transaction that
  // fails more than one is refused with the error of the first.
  //
  // go-qrl checks the nonce and the kind of the sending account together, and
  // skips both for a call that is only simulated.
  if (options.skipNonce !== true) {
    await validateNonce(stateManager, sender, tx.nonce)
    await validateSenderHasNoCode(stateManager, sender)
  }

  const gasPrice = effectiveGasPrice(tx, context)

  const maxGasCost = tx.gasLimit * tx.gasFeeCap
  const upfrontCost = maxGasCost + tx.value
  if (options.skipBalance !== true && (await stateManager.getBalance(sender)) < upfrontCost) {
    throw runTxError('INSUFFICIENT_FUNDS', 'QRL sender has insufficient funds')
  }

  // go-qrl takes the gas limit of a transaction out of the gas of its block.
  if (options.blockGasUsed !== undefined && tx.gasLimit > context.gasLimit - options.blockGasUsed) {
    throw runTxError(
      'GAS_LIMIT_REACHED',
      'QRL transaction gas limit is above the gas left in the block',
    )
  }

  const intrinsic = intrinsicGas(tx)
  if (tx.gasLimit < intrinsic) {
    throw runTxError('INTRINSIC_GAS_TOO_LOW', 'QRL transaction gas limit is below intrinsic gas')
  }
  const executionGasLimit = tx.gasLimit - intrinsic

  validateInitCodeSize(tx)

  const qrvm = options.qrvm ?? new qrvmQrl.QRVM({ stateManager })
  let createdAddress: qrl.Address | undefined
  if (tx.isContractCreation()) {
    const createNonce = await stateManager.getNonce(sender)
    createdAddress = createContractAddress(sender, createNonce)
  }

  const executionContext = txExecutionContext(context, gasPrice)
  const warmedAccounts = txWarmedAccounts(tx, sender, context, createdAddress)
  const warmedStorage = txWarmedStorage(tx)

  await stateManager.subBalance(sender, tx.gasLimit * gasPrice)
  // A nonce is of 64 bits. The checks above keep an account from going past
  // the last one. Where they are skipped, go-qrl starts the account of a call
  // over at 0 and fails a creation, which is left without a nonce to go to.
  const nonceAtMax = (await stateManager.getNonce(sender)) === MAX_NONCE
  if (!nonceAtMax) {
    await stateManager.incrementNonce(sender)
  } else if (!tx.isContractCreation()) {
    await stateManager.setNonce(sender, 0n)
  }

  await stateManager.checkpoint()
  try {
    let execution: qrvmQrl.ExecutionResult

    if (tx.isContractCreation() && nonceAtMax) {
      // Nothing was run: the gas of the creation is all left.
      execution = {
        returnValue: new Uint8Array(0),
        gasUsed: 0n,
        gasRemaining: executionGasLimit,
        gasRefund: 0n,
        exceptionError: new qrvmQrl.VMError('QRL nonce overflow'),
      }
    } else if (tx.isContractCreation() && (await isContract(stateManager, createdAddress!))) {
      execution = failedCreation(
        new Uint8Array(0),
        executionGasLimit,
        'QRL contract address collision',
      )
    } else if (tx.isContractCreation()) {
      // A contract starts at nonce 1, the first nonce of what it creates.
      await stateManager.setNonce(createdAddress!, 1n)
      await transferValue(stateManager, sender, createdAddress!, tx.value)
      execution = await qrvm.runCode({
        to: createdAddress!,
        caller: sender,
        origin: sender,
        code: tx.data,
        value: tx.value,
        gasLimit: executionGasLimit,
        warmedAccounts,
        warmedStorage,
        context: executionContext,
      })
      if (execution.exceptionError === undefined) {
        if (
          qrvm.allowUnlimitedContractSize !== true &&
          !isValidDeployedCode(execution.returnValue)
        ) {
          execution = failedCreation(
            execution.returnValue,
            executionGasLimit,
            'QRL invalid deployed code',
          )
        } else {
          // A creation that cannot pay for storing its code fails and loses
          // its gas.
          const depositGas = qrvmQrl.codeDepositGas(execution.returnValue.length)
          if (execution.gasRemaining < depositGas) {
            execution = failedCreation(
              execution.returnValue,
              executionGasLimit,
              'QRL contract creation code storage out of gas',
            )
          } else {
            await stateManager.putCode(createdAddress!, execution.returnValue)
            execution = {
              ...execution,
              gasUsed: execution.gasUsed + depositGas,
              gasRemaining: execution.gasRemaining - depositGas,
            }
          }
        }
      }
    } else {
      await transferValue(stateManager, sender, tx.to!, tx.value)
      execution = await qrvm.runCall({
        to: tx.to!,
        caller: sender,
        origin: sender,
        data: tx.data,
        value: tx.value,
        gasLimit: executionGasLimit,
        warmedAccounts,
        warmedStorage,
        context: executionContext,
      })
    }

    const gasTip = effectiveGasTip(tx, context, gasPrice)
    if (execution.exceptionError !== undefined) {
      await stateManager.revert()
      await refundRemainingGas(stateManager, sender, execution, intrinsic, gasPrice)
      await payCoinbase(stateManager, context.coinbase, execution, intrinsic, gasTip)
      await stateManager.cleanupTouchedAccounts()
      return buildResult(tx, sender, gasPrice, execution, intrinsic, 0, createdAddress)
    }

    await refundRemainingGas(stateManager, sender, execution, intrinsic, gasPrice)
    await payCoinbase(stateManager, context.coinbase, execution, intrinsic, gasTip)
    await stateManager.commit()
    // The transaction ends: go-qrl drops the empty accounts it touched.
    await stateManager.cleanupTouchedAccounts()

    return buildResult(tx, sender, gasPrice, execution, intrinsic, 1, createdAddress)
  } catch (error) {
    await stateManager.revert()
    throw error
  }
}

export function effectiveGasPrice(
  tx: txQrl.DynamicFeeTransaction,
  context: NormalizedRunTxContext,
): bigint {
  if (context.noBaseFee && tx.gasFeeCap === 0n && tx.gasTipCap === 0n) {
    return 0n
  }
  // go-qrl takes neither a fee cap nor a tip of more than 256 bits.
  if (tx.gasFeeCap > MAX_FEE_PER_GAS) {
    throw runTxError('FEE_CAP_VERY_HIGH', 'QRL gas fee cap is above 256 bits')
  }
  if (tx.gasTipCap > MAX_FEE_PER_GAS) {
    throw runTxError('TIP_VERY_HIGH', 'QRL gas tip cap is above 256 bits')
  }
  if (tx.gasFeeCap < tx.gasTipCap) {
    throw runTxError('FEE_CAP_BELOW_TIP', 'QRL gas fee cap is below gas tip cap')
  }
  if (tx.gasFeeCap < context.baseFee) {
    throw runTxError('FEE_CAP_BELOW_BASE_FEE', 'QRL gas fee cap is below base fee')
  }
  const tipPlusBaseFee = tx.gasTipCap + context.baseFee
  return tipPlusBaseFee < tx.gasFeeCap ? tipPlusBaseFee : tx.gasFeeCap
}

// What the coinbase earns for a unit of gas: the part of the gas price above
// the base fee, which is burned.
function effectiveGasTip(
  tx: txQrl.DynamicFeeTransaction,
  context: NormalizedRunTxContext,
  gasPrice: bigint,
): bigint {
  if (context.noBaseFee && tx.gasFeeCap === 0n && tx.gasTipCap === 0n) {
    return 0n
  }
  return gasPrice - context.baseFee
}

async function resolveSender(
  options: RunTxOptions,
  context: NormalizedRunTxContext,
): Promise<qrl.Address> {
  if (options.sender !== undefined) {
    return options.sender
  }
  const signer = options.signer ?? txQrl.createZondSigner(context.chainId)
  try {
    return await signer.sender(options.tx)
  } catch (error) {
    throw runTxError(
      'INVALID_SENDER',
      `QRL transaction has no sender: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
}

function normalizeContext(context: RunTxContext = { chainId: 1n }): NormalizedRunTxContext {
  return {
    chainId: context.chainId,
    baseFee: context.baseFee ?? 0n,
    coinbase: context.coinbase ?? qrl.Address.zero(),
    blockNumber: context.blockNumber ?? 0n,
    timestamp: context.timestamp ?? 0n,
    gasLimit: context.gasLimit ?? 0n,
    noBaseFee: context.noBaseFee ?? true,
    prevRandao: context.prevRandao,
    blockHashes: context.blockHashes,
  }
}

// The block the transaction executes in, as its code sees it. What the context
// leaves out stays as the QRVM has it.
function txExecutionContext(
  context: NormalizedRunTxContext,
  gasPrice: bigint,
): Partial<qrvmQrl.ExecutionContext> {
  const executionContext: Partial<qrvmQrl.ExecutionContext> = {
    coinbase: context.coinbase,
    blockNumber: context.blockNumber,
    timestamp: context.timestamp,
    gasLimit: context.gasLimit,
    chainId: context.chainId,
    baseFee: context.baseFee,
    gasPrice,
  }
  if (context.prevRandao !== undefined) {
    executionContext.prevRandao = context.prevRandao
  }
  if (context.blockHashes !== undefined) {
    executionContext.blockHashes = context.blockHashes
  }
  return executionContext
}

function validateChainId(tx: txQrl.DynamicFeeTransaction, context: NormalizedRunTxContext): void {
  if (tx.chainId !== context.chainId) {
    throw runTxError('WRONG_CHAIN_ID', 'QRL transaction chain id does not match context')
  }
}

async function validateNonce(
  stateManager: stateQrl.StateManager,
  sender: qrl.Address,
  txNonce: bigint,
): Promise<void> {
  const stateNonce = await stateManager.getNonce(sender)
  if (stateNonce < txNonce) {
    throw runTxError('NONCE_TOO_HIGH', 'QRL transaction nonce is higher than state nonce')
  }
  if (stateNonce > txNonce) {
    throw runTxError('NONCE_TOO_LOW', 'QRL transaction nonce is lower than state nonce')
  }
  // A nonce is of 64 bits: there is none after the last for the account to go to.
  if (stateNonce === MAX_NONCE) {
    throw runTxError('NONCE_MAX', 'QRL account nonce is at its maximum')
  }
}

async function validateSenderHasNoCode(
  stateManager: stateQrl.StateManager,
  sender: qrl.Address,
): Promise<void> {
  if ((await stateManager.getCodeSize(sender)) !== 0) {
    throw runTxError('SENDER_NOT_EOA', 'QRL transaction sender is a contract')
  }
}

async function transferValue(
  stateManager: stateQrl.StateManager,
  from: qrl.Address,
  to: qrl.Address,
  value: bigint,
): Promise<void> {
  // A transfer of nothing still touches the account it is made to, as in
  // go-qrl, which drops an empty account that was touched.
  await stateManager.subBalance(from, value)
  await stateManager.addBalance(to, value)
}

async function refundRemainingGas(
  stateManager: stateQrl.StateManager,
  sender: qrl.Address,
  execution: qrvmQrl.ExecutionResult,
  intrinsic: bigint,
  gasPrice: bigint,
): Promise<void> {
  const refundableGas = execution.gasRemaining + cappedGasRefund(execution, intrinsic)
  await stateManager.addBalance(sender, refundableGas * gasPrice)
}

// The coinbase is paid for the gas the transaction used, failed or not.
async function payCoinbase(
  stateManager: stateQrl.StateManager,
  coinbase: qrl.Address,
  execution: qrvmQrl.ExecutionResult,
  intrinsic: bigint,
  gasTip: bigint,
): Promise<void> {
  // A fee of nothing still touches the coinbase.
  await stateManager.addBalance(coinbase, chargedGasUsed(execution, intrinsic) * gasTip)
}

function txWarmedAccounts(
  tx: txQrl.DynamicFeeTransaction,
  sender: qrl.Address,
  context: NormalizedRunTxContext,
  createdAddress?: qrl.Address,
): qrl.Address[] {
  // What go-qrl puts on the access list before it runs a transaction.
  const accounts = [sender, context.coinbase, ...qrvmQrl.precompileAddresses()]
  if (tx.to !== undefined) {
    accounts.push(tx.to)
  }
  if (createdAddress !== undefined) {
    accounts.push(createdAddress)
  }
  for (const tuple of tx.accessList) {
    accounts.push(tuple.address)
  }
  return accounts
}

function txWarmedStorage(tx: txQrl.DynamicFeeTransaction): qrvmQrl.WarmStorageAccess[] {
  return tx.accessList.flatMap((tuple) =>
    tuple.storageKeys.map((key) => ({
      address: tuple.address,
      key,
    })),
  )
}

function validateInitCodeSize(tx: txQrl.DynamicFeeTransaction): void {
  if (tx.isContractCreation() && tx.data.length > qrvmQrl.MAX_INIT_CODE_SIZE) {
    throw runTxError('INIT_CODE_SIZE_EXCEEDED', 'QRL init code size exceeds limit')
  }
}

export function intrinsicGas(tx: txQrl.DynamicFeeTransaction): bigint {
  let gas = tx.isContractCreation() ? 53000n : 21000n
  for (const byte of tx.data) {
    gas += byte === 0 ? 4n : 16n
  }
  if (tx.isContractCreation()) {
    gas += qrvmQrl.createInitCodeGas(tx.data.length)
  }
  for (const tuple of tx.accessList) {
    gas += 2400n + BigInt(tuple.storageKeys.length) * 1900n
  }
  return gas
}

function isValidDeployedCode(code: Uint8Array): boolean {
  return code.length <= qrvmQrl.MAX_CODE_SIZE && code[0] !== 0xef
}

function chargedGasUsed(execution: qrvmQrl.ExecutionResult, intrinsic: bigint): bigint {
  return intrinsic + execution.gasUsed - cappedGasRefund(execution, intrinsic)
}

function cappedGasRefund(execution: qrvmQrl.ExecutionResult, intrinsic: bigint): bigint {
  const maxRefund = (intrinsic + execution.gasUsed) / 5n
  return execution.gasRefund < maxRefund ? execution.gasRefund : maxRefund
}

async function isContract(
  stateManager: stateQrl.StateManager,
  address: qrl.Address,
): Promise<boolean> {
  return (
    (await stateManager.getNonce(address)) !== 0n || (await stateManager.getCodeSize(address)) !== 0
  )
}

// A creation that fails for another reason than a revert of its init code
// uses all the gas of the transaction.
function failedCreation(
  returnValue: Uint8Array,
  gasLimit: bigint,
  message: string,
): qrvmQrl.ExecutionResult {
  return {
    returnValue,
    gasUsed: gasLimit,
    gasRemaining: 0n,
    gasRefund: 0n,
    exceptionError: new qrvmQrl.VMError(message),
  }
}

function buildResult(
  tx: txQrl.DynamicFeeTransaction,
  sender: qrl.Address,
  gasPrice: bigint,
  execution: qrvmQrl.ExecutionResult,
  intrinsic: bigint,
  status: 0 | 1,
  createdAddress?: qrl.Address,
): RunTxResult {
  return {
    txHash: tx.hash(),
    sender,
    to: tx.to,
    createdAddress,
    returnValue: new Uint8Array(execution.returnValue),
    gasUsed: chargedGasUsed(execution, intrinsic),
    gasRemaining: execution.gasRemaining + cappedGasRefund(execution, intrinsic),
    gasRefund: execution.gasRefund,
    totalGasSpent: chargedGasUsed(execution, intrinsic) * gasPrice,
    effectiveGasPrice: gasPrice,
    executionError: execution.exceptionError,
    status,
    logs: (execution.logs ?? []).map(copyExecutionLog),
  }
}

function copyExecutionLog(log: qrvmQrl.ExecutionLog): qrvmQrl.ExecutionLog {
  return {
    address: qrl.Address.fromBytes(log.address.toBytes()),
    topics: log.topics.map((topic) => new Uint8Array(topic)),
    data: new Uint8Array(log.data),
  }
}
