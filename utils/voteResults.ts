// Pure helpers for vote-tally rendering and proposal eligibility.
// Extracted out of `app/(tabs)/index.tsx` so they can be unit-tested without
// having to mount the screen.

import type { ProposalInfo } from '@rarimo/rarime-rn-sdk';
import {
  MAINNET_BIO_PASSPORT_VOTING_ADDRESS,
  MAINNET_ID_CARD_VOTING_ADDRESS,
} from '@/constants/rarimo/config';

export type VoteTotals = {
  percents: number[];
  counts: number[];
  total: number;
};

/**
 * Turns the on-chain `votingResults` matrix into per-variant percentages and
 * counts. The contract returns `bigint[][]` where the first row is the tallies
 * for the first question's variants. The contract may pad with zeros, so we
 * slice to the actual variant count before summing.
 */
export const computeVoteResults = (
  votingResults: bigint[][] | null | undefined,
  variantCount: number,
): VoteTotals => {
  if (!votingResults || votingResults.length === 0 || !votingResults[0]) {
    return { percents: [], counts: [], total: 0 };
  }
  const results = votingResults[0].slice(0, variantCount);
  const total = results.reduce((sum, v) => sum + v, 0n);
  const percents = results.map((v) =>
    total > 0n ? Number((v * 10000n) / total) / 100 : 0,
  );
  const counts = results.map((v) => Number(v));
  return { percents, counts, total: Number(total) };
};

// "FRA" packed as ASCII bigint: 0x46 0x52 0x41 = 4_608_577. Matches how the
// Rarime SDK encodes ProposalCriteria.citizenshipWhitelist entries
// (see Step11.tsx: BigInt('0x' + Buffer.from(issuingCountry).toString('hex'))).
export const FRA_BIGINT = BigInt('0x465241');

/**
 * Pack a 3-letter ICAO country code (e.g. "FRA", "DEU") into the same
 * ASCII-big-endian bigint format the Rarime SDK uses for
 * `ProposalCriteria.citizenshipWhitelist` entries. Useful when comparing
 * an MRZ-derived nationality against an on-chain whitelist.
 */
export const citizenshipToBigInt = (country: string): bigint => {
  if (!country) return 0n;
  const hex = country
    .split('')
    .map((ch) => ch.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('');
  return BigInt('0x' + hex);
};

/**
 * Returns true if the given 3-letter country code is allowed by the
 * proposal's citizenship whitelist. Empty/missing whitelist → open to
 * any country (returns true). Pass the MRZ's `nationality` (e.g. "FRA")
 * directly.
 */
export const isCitizenshipAllowed = (
  country: string,
  whitelist: readonly bigint[] | undefined,
): boolean => {
  if (!whitelist || whitelist.length === 0) return true;
  const packed = citizenshipToBigInt(country);
  return whitelist.some((c) => c === packed);
};

/**
 * A proposal is French-compatible if its citizenshipWhitelist either is empty
 * (open to all countries) or explicitly contains FRA.
 */
export const isFrenchCompatible = (p: ProposalInfo): boolean => {
  const whitelist = p.criteria?.citizenshipWhitelist;
  if (!whitelist || whitelist.length === 0) return true;
  return whitelist.some((c: bigint) => c === FRA_BIGINT);
};

/** BioPassportVoting on Mainnet (Gnosis) — TD3 passport flow. Proposals
 * whose `sendVoteContractAddress` is something else (typically IDCardVoting
 * for TD1 national-ID cards) cannot be voted on with a passport: each voting
 * contract holds one verifier and rejects the other document's proof. */
const BIO_PASSPORT_VOTING_ADDRESS = MAINNET_BIO_PASSPORT_VOTING_ADDRESS.toLowerCase();
const ID_CARD_VOTING_ADDRESS = MAINNET_ID_CARD_VOTING_ADDRESS.toLowerCase();

/** Whether the proposal can be voted on with a TD3 passport — i.e. its
 * voting contract is BioPassportVoting. */
export const isPassportVotingTarget = (p: ProposalInfo): boolean => {
  const target = p.sendVoteContractAddress?.toLowerCase();
  return target === BIO_PASSPORT_VOTING_ADDRESS;
};

/** Whether the proposal can be voted on with a TD1 national ID card — i.e.
 * its voting contract is IDCardVoting. */
export const isIdCardVotingTarget = (p: ProposalInfo): boolean => {
  const target = p.sendVoteContractAddress?.toLowerCase();
  return target === ID_CARD_VOTING_ADDRESS;
};
