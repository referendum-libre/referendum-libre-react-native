/**
 * Which document a proposal is for, and whether a given document may vote on
 * it — decided locally, before any proof is generated.
 *
 * A proposal is for ONE document type. It names one voting contract
 * (`sendVoteContractAddress`, the first entry of its on-chain
 * `votingWhitelist`), and each voting contract holds one verifier:
 * BioPassportVoting verifies passport (TD3) proofs, IDCardVoting verifies
 * ID-card (TD1) proofs. The same question asked of both document types is
 * two separate proposals with two separate tallies; the app shows them as two
 * entries and never pairs or sums them.
 *
 * Without this check a holder of the wrong document would register, wait for
 * a proof, and only then be refused by the contract.
 */
import {
  MAINNET_BIO_PASSPORT_VOTING_ADDRESS,
  MAINNET_ID_CARD_VOTING_ADDRESS,
  type Network,
} from '@/constants/rarimo/config';
import type { DocType } from '@/utils/passport-key-db';
import { isCitizenshipAllowed } from '@/utils/voteResults';

export type VoteDocument = DocType;

/** Voting contracts known to verify each document's proof, per network. A
 * contract missing from here is not guessed at: adding one is a deliberate
 * edit. Testnet has none pinned, so nothing is enforced there. */
export const VOTING_CONTRACTS: Readonly<
  Record<Network, Readonly<Record<VoteDocument, readonly string[]>>>
> = {
  mainnet: {
    idCard: [MAINNET_ID_CARD_VOTING_ADDRESS.toLowerCase()],
    passport: [MAINNET_BIO_PASSPORT_VOTING_ADDRESS.toLowerCase()],
  },
  testnet: { idCard: [], passport: [] },
};

/** The document type a voting contract accepts, or null when this build does
 * not know the contract. */
export function documentOfContract(
  network: Network,
  address: string | undefined | null,
): VoteDocument | null {
  if (!address) return null;
  const a = address.toLowerCase();
  const known = VOTING_CONTRACTS[network];
  if (known.idCard.includes(a)) return 'idCard';
  if (known.passport.includes(a)) return 'passport';
  return null;
}

export type IneligibilityReason =
  | 'not-started'
  | 'ended'
  | 'multi-question'
  | 'unknown-contract'
  | 'wrong-document'
  | 'citizenship';

export type EligibilityVerdict = { ok: true } | { ok: false; reason: IneligibilityReason };

/** The slice of the SDK's ProposalInfo this rule reads. */
export interface EligibilityProposal {
  sendVoteContractAddress?: string;
  startTimestamp: bigint | number | string;
  duration: bigint | number | string;
  questions?: readonly unknown[];
  criteria?: { citizenshipWhitelist?: readonly bigint[] };
}

export interface EligibilityContext {
  network: Network;
  /** 3-letter issuing country from the MRZ, when a document was scanned. */
  citizenship?: string;
  nowSeconds?: number;
}

/**
 * May `document` vote on `proposal` right now, by the local rules alone?
 * The order decides which reason is reported: a closed question is "ended"
 * whatever document is held. Age and expiry bounds are left to the SDK's own
 * check (FreedomTool.verify), which applies them as the circuit does.
 */
export function checkVoteEligibility(
  proposal: EligibilityProposal,
  document: VoteDocument,
  ctx: EligibilityContext,
): EligibilityVerdict {
  const start = BigInt(proposal.startTimestamp);
  const duration = BigInt(proposal.duration);
  const now = BigInt(Math.floor(ctx.nowSeconds ?? Date.now() / 1000));
  if (now < start) return { ok: false, reason: 'not-started' };
  if (now > start + duration) return { ok: false, reason: 'ended' };

  // The app sends one answer; the contracts reject vote.length !== questions.length.
  if ((proposal.questions?.length ?? 0) !== 1) return { ok: false, reason: 'multi-question' };

  const contractDocument = documentOfContract(ctx.network, proposal.sendVoteContractAddress);
  if (contractDocument === null) {
    // Nothing is pinned on testnet: let the contract decide there.
    if (ctx.network !== 'mainnet') return { ok: true };
    return { ok: false, reason: 'unknown-contract' };
  }
  if (contractDocument !== document) return { ok: false, reason: 'wrong-document' };

  if (
    ctx.citizenship &&
    !isCitizenshipAllowed(ctx.citizenship, proposal.criteria?.citizenshipWhitelist)
  ) {
    return { ok: false, reason: 'citizenship' };
  }
  return { ok: true };
}

/** i18n key of the message for a refusal. `wrong-document` is keyed by the
 * document the PROPOSAL needs, so the text can name it. */
export function refusalMessageKey(
  reason: IneligibilityReason,
  proposalDocument: VoteDocument | null,
): string {
  switch (reason) {
    case 'not-started':
      return 'voting.step11VotingNotStarted';
    case 'ended':
      return 'voting.step11VotingEnded';
    case 'wrong-document':
      return proposalDocument === 'passport'
        ? 'voting.voteErrors.needsPassport'
        : 'voting.voteErrors.needsIdCard';
    case 'citizenship':
      return 'voting.voteErrors.citizenship';
    case 'multi-question':
      return 'voting.voteErrors.multiQuestion';
    case 'unknown-contract':
    default:
      return 'voting.voteErrors.contractUnknown';
  }
}
