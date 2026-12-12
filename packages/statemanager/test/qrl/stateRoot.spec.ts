import { bytesToHex, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl as stateQrl } from '../../src/index.ts'

interface StateRootCase {
  name: string
  alloc: stateQrl.QRLGenesisState
  stateRoot: string
}

// Post-states and their state roots from go-qrl's state transition tests
// (cmd/qrvm/testdata/<n>/exp.json).
const CASES: StateRootCase[] = [
  {
    name: 'testdata/1: two accounts without code',
    alloc: {
      Q00000000000000000000000000000000c0DecafEc0dEcAfec0DECaFEC0DecaFEC0decAfec0DECAFec0DeCAFEC0DECafec0dEcaFEc0DecAfeC0DEcafeC0deCaFE:
        {
          balance: '0x1',
        },
      Qe22eb845C3857b8CfD5F272FeD318C9463173C496173A37B72ce3372eAFB629EEe124d8B0fcDC329d0ef174374Aed94cA46beADf0E6b593bF71F5abD43E96853:
        {
          balance: '0xfffffffffffadf7',
          nonce: 1,
        },
    },
    stateRoot:
      '0x16da589eb1c6d457b79c0a1738b6971074584aafd9797086d4eeee212c33658489da2ac02078f6392e1e80cb381e28e72c986774c50e270cd7973b1c21ac7421',
  },
  {
    name: 'testdata/3: an account with code',
    alloc: {
      Q0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000095e7BAEa6a6c7C4c2DFEb977eFAC326Af552d87:
        {
          balance: '0xde0b6b3a76586a0',
          code: '0x600140',
        },
      Q23b66a9c42ab8fF57b2A7216470F682d7A9a0d94aFB3B18C9bff309F48615502b124A2177BeEE50B0A3b3a0944C0D018707b4E361A92c0dE432F6758Ce6Fe843:
        {
          balance: '0xde0b6b3a5c7de60',
          nonce: 1,
        },
    },
    stateRoot:
      '0x89cacac8eba8751f5d177380929d3c9e80571731cd9f6b5b1ef973dc5b13b6d762763dbb1d32846a53333b79dd6c5e0ca528b36a62ed16f7392c4bac976bcf40',
  },
  {
    name: 'testdata/13: three accounts, one with code',
    alloc: {
      Q0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000A94F5374FCe5eDbC8e2a8697c15331677e6Ebf0B:
        {
          balance: '0x10000000000',
          nonce: 1,
        },
      Q11111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111:
        {
          balance: '0x10000000000',
          nonce: 1,
          code: '0xfe',
        },
      Q23b66a9c42ab8fF57b2A7216470F682d7A9a0d94aFB3B18C9bff309F48615502b124A2177BeEE50B0A3b3a0944C0D018707b4E361A92c0dE432F6758Ce6Fe843:
        {
          balance: '0xfffffc741a20',
          nonce: 3,
        },
    },
    stateRoot:
      '0x21096a864ecdc3d8dcfd5eb993d570d1169f177a369be0da5f93b306efb68bc13ba3881425698fbe530c2b4b7c7078efcb7f1f143ef4cefcee53a1b4f6d152b5',
  },
  {
    name: 'testdata/24: an account with code and storage',
    alloc: {
      Q00000000000000000000000000000000000000000000000000000000000000000000000000000000000000008a8eAFb1Cf62BfbEB1741769daE1a9dD47996192:
        {
          balance: '0xfeedbeaf',
          code: '0x44600055',
          storage: {
            '0x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000':
              '0x000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000deadc0de',
          },
        },
      Q4d8A013e3E0F6Ae973e9ef0C3247932950741486fB1a1ead60214cB5e35B1406869D47ec7A16B2280e2c6fe931465C7BC0B1844F34d535800F81EaA6590a2895:
        {
          balance: '0x5ffd4878b906ff72',
          nonce: 174,
        },
    },
    stateRoot:
      '0xfee24cfe06f91f4d91da561b541c28c069c35ba135d8a0302242e244718db46ac7e1c41c2ea65431609e3f2ce08e258f050d9c7201f542b6177d74494bf05b37',
  },
]

describe('QRL state root', () => {
  for (const testCase of CASES) {
    it(`matches go-qrl for ${testCase.name}`, async () => {
      const state = new stateQrl.QRLStateManager({ genesis: testCase.alloc })

      assert.strictEqual(bytesToHex(await state.getStateRoot()), testCase.stateRoot)
    })
  }

  it('leaves a slot that holds zero out of the storage trie', async () => {
    const [{ alloc }] = CASES
    const [address] = Object.keys(alloc)
    const state = new stateQrl.QRLStateManager({ genesis: alloc })
    const stateRoot = bytesToHex(await state.getStateRoot())

    await state.putStorage(
      utilQrl.QRLAddress.fromString(address),
      new Uint8Array(64).fill(1),
      new Uint8Array(64),
    )

    assert.strictEqual(bytesToHex(await state.getStateRoot()), stateRoot)
  })
})
