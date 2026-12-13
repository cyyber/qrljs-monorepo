import { qrl as evmQrl } from '@theqrl/evm'
import type { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as txQrl } from '@theqrl/tx'
import { qrl } from '@theqrl/util'

import { createQRLContractAddress } from './address.ts'
import { type NormalizedQRLRunTxContext, type QRLRunTxContext } from './context.ts'
import { qrlRunTxError } from './errors.ts'

import type { QRLRunTxResult } from './result.ts'

export interface QRLRunTxOptions {
  tx: txQrl.QRLDynamicFeeTransaction
  stateManager: stateQrl.QRLStateManager
  evm?: evmQrl.QRLEVM
  /**
   * The sender of the transaction. Given, the signature of the transaction
   * is not looked at. Without it the sender is derived from the signature
   * as go-qrl does, and a transaction without a signature of its own is
   * refused.
   */
  sender?: qrl.QRLAddress
  /** Derives the sender in place of the signer of go-qrl for the chain of the context. */
  signer?: txQrl.QRLSigner
  context?: QRLRunTxContext
  skipBalance?: boolean
  skipNonce?: boolean
  /**
   * The gas the transactions before this one have used in its block. Given,
   * the gas limit of the transaction has to fit in the gas the block has
   * left, of the gas limit in the context, as go-qrl has it.
   */
  blockGasUsed?: bigint
}

const QRL_MAX_FEE_PER_GAS = (1n << 256n) - 1n
const QRL_MAX_NONCE = (1n << 64n) - 1n

export async function runQRLTx(options: QRLRunTxOptions): Promise<QRLRunTxResult> {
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

  const effectiveGasPrice = effectiveQrlGasPrice(tx, context)

  const maxGasCost = tx.gasLimit * tx.gasFeeCap
  const upfrontCost = maxGasCost + tx.value
  if (options.skipBalance !== true && (await stateManager.getBalance(sender)) < upfrontCost) {
    throw qrlRunTxError('INSUFFICIENT_FUNDS', 'QRL sender has insufficient funds')
  }

  // go-qrl takes the gas limit of a transaction out of the gas of its block.
  if (options.blockGasUsed !== undefined && tx.gasLimit > context.gasLimit - options.blockGasUsed) {
    throw qrlRunTxError(
      'GAS_LIMIT_REACHED',
      'QRL transaction gas limit is above the gas left in the block',
    )
  }

  const intrinsicGas = qrlIntrinsicGas(tx)
  if (tx.gasLimit < intrinsicGas) {
    throw qrlRunTxError('INTRINSIC_GAS_TOO_LOW', 'QRL transaction gas limit is below intrinsic gas')
  }
  const executionGasLimit = tx.gasLimit - intrinsicGas

  validateQrlInitCodeSize(tx)

  const evm = options.evm ?? new evmQrl.QRLEVM({ stateManager })
  let createdAddress: qrl.QRLAddress | undefined
  if (tx.isContractCreation()) {
    const createNonce = await stateManager.getNonce(sender)
    createdAddress = createQRLContractAddress(sender, createNonce)
  }

  const executionContext = qrlTxExecutionContext(context, effectiveGasPrice)
  const warmedAccounts = qrlTxWarmedAccounts(tx, sender, context, createdAddress)
  const warmedStorage = qrlTxWarmedStorage(tx)

  await stateManager.subBalance(sender, tx.gasLimit * effectiveGasPrice)
  // A nonce is of 64 bits. The checks above keep an account from going past
  // the last one. Where they are skipped, go-qrl starts the account of a call
  // over at 0 and fails a creation, which is left without a nonce to go to.
  const nonceAtMax = (await stateManager.getNonce(sender)) === QRL_MAX_NONCE
  if (!nonceAtMax) {
    await stateManager.incrementNonce(sender)
  } else if (!tx.isContractCreation()) {
    await stateManager.setNonce(sender, 0n)
  }

  await stateManager.checkpoint()
  try {
    let execution: evmQrl.QRLExecutionResult

    if (tx.isContractCreation() && nonceAtMax) {
      // Nothing was run: the gas of the creation is all left.
      execution = {
        returnValue: new Uint8Array(0),
        gasUsed: 0n,
        gasRemaining: executionGasLimit,
        gasRefund: 0n,
        exceptionError: new evmQrl.QRLVMError('QRL nonce overflow'),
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
      execution = await evm.runCode({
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
          evm.allowUnlimitedContractSize !== true &&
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
          const depositGas = evmQrl.qrlCodeDepositGas(execution.returnValue.length)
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
      execution = await evm.runCall({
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

    const gasTip = effectiveQrlGasTip(tx, context, effectiveGasPrice)
    if (execution.exceptionError !== undefined) {
      await stateManager.revert()
      await refundRemainingGas(stateManager, sender, execution, intrinsicGas, effectiveGasPrice)
      await payCoinbase(stateManager, context.coinbase, execution, intrinsicGas, gasTip)
      await stateManager.cleanupTouchedAccounts()
      return buildResult(tx, sender, effectiveGasPrice, execution, intrinsicGas, 0, createdAddress)
    }

    await refundRemainingGas(stateManager, sender, execution, intrinsicGas, effectiveGasPrice)
    await payCoinbase(stateManager, context.coinbase, execution, intrinsicGas, gasTip)
    await stateManager.commit()
    // The transaction ends: go-qrl drops the empty accounts it touched.
    await stateManager.cleanupTouchedAccounts()

    return buildResult(tx, sender, effectiveGasPrice, execution, intrinsicGas, 1, createdAddress)
  } catch (error) {
    await stateManager.revert()
    throw error
  }
}

export function effectiveQrlGasPrice(
  tx: txQrl.QRLDynamicFeeTransaction,
  context: NormalizedQRLRunTxContext,
): bigint {
  if (context.noBaseFee && tx.gasFeeCap === 0n && tx.gasTipCap === 0n) {
    return 0n
  }
  // go-qrl takes neither a fee cap nor a tip of more than 256 bits.
  if (tx.gasFeeCap > QRL_MAX_FEE_PER_GAS) {
    throw qrlRunTxError('FEE_CAP_VERY_HIGH', 'QRL gas fee cap is above 256 bits')
  }
  if (tx.gasTipCap > QRL_MAX_FEE_PER_GAS) {
    throw qrlRunTxError('TIP_VERY_HIGH', 'QRL gas tip cap is above 256 bits')
  }
  if (tx.gasFeeCap < tx.gasTipCap) {
    throw qrlRunTxError('FEE_CAP_BELOW_TIP', 'QRL gas fee cap is below gas tip cap')
  }
  if (tx.gasFeeCap < context.baseFee) {
    throw qrlRunTxError('FEE_CAP_BELOW_BASE_FEE', 'QRL gas fee cap is below base fee')
  }
  const tipPlusBaseFee = tx.gasTipCap + context.baseFee
  return tipPlusBaseFee < tx.gasFeeCap ? tipPlusBaseFee : tx.gasFeeCap
}

// What the coinbase earns for a unit of gas: the part of the gas price above
// the base fee, which is burned.
function effectiveQrlGasTip(
  tx: txQrl.QRLDynamicFeeTransaction,
  context: NormalizedQRLRunTxContext,
  effectiveGasPrice: bigint,
): bigint {
  if (context.noBaseFee && tx.gasFeeCap === 0n && tx.gasTipCap === 0n) {
    return 0n
  }
  return effectiveGasPrice - context.baseFee
}

async function resolveSender(
  options: QRLRunTxOptions,
  context: NormalizedQRLRunTxContext,
): Promise<qrl.QRLAddress> {
  if (options.sender !== undefined) {
    return options.sender
  }
  const signer = options.signer ?? txQrl.createQRLTxSigner(context.chainId)
  try {
    return await signer.sender(options.tx)
  } catch (error) {
    throw qrlRunTxError(
      'INVALID_SENDER',
      `QRL transaction has no sender: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
}

function normalizeContext(context: QRLRunTxContext = { chainId: 1n }): NormalizedQRLRunTxContext {
  return {
    chainId: context.chainId,
    baseFee: context.baseFee ?? 0n,
    coinbase: context.coinbase ?? qrl.QRLAddress.zero(),
    blockNumber: context.blockNumber ?? 0n,
    timestamp: context.timestamp ?? 0n,
    gasLimit: context.gasLimit ?? 0n,
    noBaseFee: context.noBaseFee ?? true,
    prevRandao: context.prevRandao,
    blockHashes: context.blockHashes,
  }
}

// The block the transaction executes in, as its code sees it. What the context
// leaves out stays as the EVM has it.
function qrlTxExecutionContext(
  context: NormalizedQRLRunTxContext,
  effectiveGasPrice: bigint,
): Partial<evmQrl.QRLExecutionContext> {
  const executionContext: Partial<evmQrl.QRLExecutionContext> = {
    coinbase: context.coinbase,
    blockNumber: context.blockNumber,
    timestamp: context.timestamp,
    gasLimit: context.gasLimit,
    chainId: context.chainId,
    baseFee: context.baseFee,
    gasPrice: effectiveGasPrice,
  }
  if (context.prevRandao !== undefined) {
    executionContext.prevRandao = context.prevRandao
  }
  if (context.blockHashes !== undefined) {
    executionContext.blockHashes = context.blockHashes
  }
  return executionContext
}

function validateChainId(
  tx: txQrl.QRLDynamicFeeTransaction,
  context: NormalizedQRLRunTxContext,
): void {
  if (tx.chainId !== context.chainId) {
    throw qrlRunTxError('WRONG_CHAIN_ID', 'QRL transaction chain id does not match context')
  }
}

async function validateNonce(
  stateManager: stateQrl.QRLStateManager,
  sender: qrl.QRLAddress,
  txNonce: bigint,
): Promise<void> {
  const stateNonce = await stateManager.getNonce(sender)
  if (stateNonce < txNonce) {
    throw qrlRunTxError('NONCE_TOO_HIGH', 'QRL transaction nonce is higher than state nonce')
  }
  if (stateNonce > txNonce) {
    throw qrlRunTxError('NONCE_TOO_LOW', 'QRL transaction nonce is lower than state nonce')
  }
  // A nonce is of 64 bits: there is none after the last for the account to go to.
  if (stateNonce === QRL_MAX_NONCE) {
    throw qrlRunTxError('NONCE_MAX', 'QRL account nonce is at its maximum')
  }
}

async function validateSenderHasNoCode(
  stateManager: stateQrl.QRLStateManager,
  sender: qrl.QRLAddress,
): Promise<void> {
  if ((await stateManager.getCodeSize(sender)) !== 0) {
    throw qrlRunTxError('SENDER_NOT_EOA', 'QRL transaction sender is a contract')
  }
}

async function transferValue(
  stateManager: stateQrl.QRLStateManager,
  from: qrl.QRLAddress,
  to: qrl.QRLAddress,
  value: bigint,
): Promise<void> {
  // A transfer of nothing still touches the account it is made to, as in
  // go-qrl, which drops an empty account that was touched.
  await stateManager.subBalance(from, value)
  await stateManager.addBalance(to, value)
}

async function refundRemainingGas(
  stateManager: stateQrl.QRLStateManager,
  sender: qrl.QRLAddress,
  execution: evmQrl.QRLExecutionResult,
  intrinsicGas: bigint,
  effectiveGasPrice: bigint,
): Promise<void> {
  const refundableGas = execution.gasRemaining + cappedGasRefund(execution, intrinsicGas)
  await stateManager.addBalance(sender, refundableGas * effectiveGasPrice)
}

// The coinbase is paid for the gas the transaction used, failed or not.
async function payCoinbase(
  stateManager: stateQrl.QRLStateManager,
  coinbase: qrl.QRLAddress,
  execution: evmQrl.QRLExecutionResult,
  intrinsicGas: bigint,
  gasTip: bigint,
): Promise<void> {
  // A fee of nothing still touches the coinbase.
  await stateManager.addBalance(coinbase, chargedGasUsed(execution, intrinsicGas) * gasTip)
}

function qrlTxWarmedAccounts(
  tx: txQrl.QRLDynamicFeeTransaction,
  sender: qrl.QRLAddress,
  context: NormalizedQRLRunTxContext,
  createdAddress?: qrl.QRLAddress,
): qrl.QRLAddress[] {
  // What go-qrl puts on the access list before it runs a transaction.
  const accounts = [sender, context.coinbase, ...evmQrl.qrlPrecompileAddresses()]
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

function qrlTxWarmedStorage(tx: txQrl.QRLDynamicFeeTransaction): evmQrl.QRLWarmStorageAccess[] {
  return tx.accessList.flatMap((tuple) =>
    tuple.storageKeys.map((key) => ({
      address: tuple.address,
      key,
    })),
  )
}

function validateQrlInitCodeSize(tx: txQrl.QRLDynamicFeeTransaction): void {
  if (tx.isContractCreation() && tx.data.length > evmQrl.QRL_MAX_INIT_CODE_SIZE) {
    throw qrlRunTxError('INIT_CODE_SIZE_EXCEEDED', 'QRL init code size exceeds limit')
  }
}

export function qrlIntrinsicGas(tx: txQrl.QRLDynamicFeeTransaction): bigint {
  let gas = tx.isContractCreation() ? 53000n : 21000n
  for (const byte of tx.data) {
    gas += byte === 0 ? 4n : 16n
  }
  if (tx.isContractCreation()) {
    gas += evmQrl.qrlCreateInitCodeGas(tx.data.length)
  }
  for (const tuple of tx.accessList) {
    gas += 2400n + BigInt(tuple.storageKeys.length) * 1900n
  }
  return gas
}

function isValidDeployedCode(code: Uint8Array): boolean {
  return code.length <= evmQrl.QRL_MAX_CODE_SIZE && code[0] !== 0xef
}

function chargedGasUsed(execution: evmQrl.QRLExecutionResult, intrinsicGas: bigint): bigint {
  return intrinsicGas + execution.gasUsed - cappedGasRefund(execution, intrinsicGas)
}

function cappedGasRefund(execution: evmQrl.QRLExecutionResult, intrinsicGas: bigint): bigint {
  const maxRefund = (intrinsicGas + execution.gasUsed) / 5n
  return execution.gasRefund < maxRefund ? execution.gasRefund : maxRefund
}

async function isContract(
  stateManager: stateQrl.QRLStateManager,
  address: qrl.QRLAddress,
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
): evmQrl.QRLExecutionResult {
  return {
    returnValue,
    gasUsed: gasLimit,
    gasRemaining: 0n,
    gasRefund: 0n,
    exceptionError: new evmQrl.QRLVMError(message),
  }
}

function buildResult(
  tx: txQrl.QRLDynamicFeeTransaction,
  sender: qrl.QRLAddress,
  effectiveGasPrice: bigint,
  execution: evmQrl.QRLExecutionResult,
  intrinsicGas: bigint,
  status: 0 | 1,
  createdAddress?: qrl.QRLAddress,
): QRLRunTxResult {
  return {
    txHash: tx.hash(),
    sender,
    to: tx.to,
    createdAddress,
    returnValue: new Uint8Array(execution.returnValue),
    gasUsed: chargedGasUsed(execution, intrinsicGas),
    gasRemaining: execution.gasRemaining + cappedGasRefund(execution, intrinsicGas),
    gasRefund: execution.gasRefund,
    totalGasSpent: chargedGasUsed(execution, intrinsicGas) * effectiveGasPrice,
    effectiveGasPrice,
    executionError: execution.exceptionError,
    status,
    logs: (execution.logs ?? []).map(copyExecutionLog),
  }
}

function copyExecutionLog(log: evmQrl.QRLExecutionLog): evmQrl.QRLExecutionLog {
  return {
    address: qrl.QRLAddress.fromBytes(log.address.toBytes()),
    topics: log.topics.map((topic) => new Uint8Array(topic)),
    data: new Uint8Array(log.data),
  }
}
