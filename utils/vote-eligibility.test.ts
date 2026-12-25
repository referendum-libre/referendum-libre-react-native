import {
  MAINNET_BIO_PASSPORT_VOTING_ADDRESS,
  MAINNET_ID_CARD_VOTING_ADDRESS,
} from '@/constants/rarimo/config';
import { checkVoteEligibility, documentOfContract, refusalMessageKey } from './vote-eligibility';
import { citizenshipToBigInt } from './voteResults';

const NOW = 1_800_000_000;
const proposal = (over: Record<string, unknown> = {}) => ({
  sendVoteContractAddress: MAINNET_ID_CARD_VOTING_ADDRESS,
  startTimestamp: BigInt(NOW - 100),
  duration: 1000n,
  questions: [{}],
  criteria: { citizenshipWhitelist: [citizenshipToBigInt('FRA')] },
  ...over,
});
const ctx = { network: 'mainnet' as const, nowSeconds: NOW, citizenship: 'FRA' };

describe('documentOfContract', () => {
  it('maps each Gnosis voting contract to its one document, case-insensitively', () => {
    expect(documentOfContract('mainnet', MAINNET_ID_CARD_VOTING_ADDRESS.toUpperCase().replace('0X', '0x'))).toBe('idCard');
    expect(documentOfContract('mainnet', MAINNET_BIO_PASSPORT_VOTING_ADDRESS)).toBe('passport');
  });
  it('does not guess for an unknown contract, a missing address or testnet', () => {
    expect(documentOfContract('mainnet', '0x0000000000000000000000000000000000000001')).toBeNull();
    expect(documentOfContract('mainnet', undefined)).toBeNull();
    expect(documentOfContract('testnet', MAINNET_ID_CARD_VOTING_ADDRESS)).toBeNull();
  });
});

describe('checkVoteEligibility', () => {
  it('accepts the document the proposal is for', () => {
    expect(checkVoteEligibility(proposal(), 'idCard', ctx)).toEqual({ ok: true });
    expect(
      checkVoteEligibility(
        proposal({ sendVoteContractAddress: MAINNET_BIO_PASSPORT_VOTING_ADDRESS }),
        'passport',
        ctx,
      ),
    ).toEqual({ ok: true });
  });

  it('refuses the other document on both kinds of proposal', () => {
    expect(checkVoteEligibility(proposal(), 'passport', ctx)).toEqual({ ok: false, reason: 'wrong-document' });
    expect(
      checkVoteEligibility(
        proposal({ sendVoteContractAddress: MAINNET_BIO_PASSPORT_VOTING_ADDRESS }),
        'idCard',
        ctx,
      ),
    ).toEqual({ ok: false, reason: 'wrong-document' });
  });

  it('reports dates before the document', () => {
    expect(checkVoteEligibility(proposal({ startTimestamp: BigInt(NOW + 10) }), 'passport', ctx)).toEqual({ ok: false, reason: 'not-started' });
    expect(checkVoteEligibility(proposal({ duration: 50n }), 'passport', ctx)).toEqual({ ok: false, reason: 'ended' });
  });

  it('refuses an unknown contract on mainnet but leaves testnet to the contract', () => {
    const p = proposal({ sendVoteContractAddress: '0x0000000000000000000000000000000000000001' });
    expect(checkVoteEligibility(p, 'idCard', ctx)).toEqual({ ok: false, reason: 'unknown-contract' });
    expect(checkVoteEligibility(p, 'idCard', { ...ctx, network: 'testnet' })).toEqual({ ok: true });
  });

  it('refuses a citizenship outside the whitelist, and a multi-question proposal', () => {
    expect(checkVoteEligibility(proposal(), 'idCard', { ...ctx, citizenship: 'DEU' })).toEqual({ ok: false, reason: 'citizenship' });
    expect(checkVoteEligibility(proposal({ criteria: { citizenshipWhitelist: [] } }), 'idCard', { ...ctx, citizenship: 'DEU' })).toEqual({ ok: true });
    expect(checkVoteEligibility(proposal({ questions: [{}, {}] }), 'idCard', ctx)).toEqual({ ok: false, reason: 'multi-question' });
  });
});

describe('refusalMessageKey', () => {
  it('names the document the proposal needs', () => {
    expect(refusalMessageKey('wrong-document', 'passport')).toBe('voting.voteErrors.needsPassport');
    expect(refusalMessageKey('wrong-document', 'idCard')).toBe('voting.voteErrors.needsIdCard');
  });
});
