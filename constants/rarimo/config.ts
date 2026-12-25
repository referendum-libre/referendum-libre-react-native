/**
 * Centralised Rarime / FreedomTool configuration for "Mainnet" and Q-Testnet.
 *
 * "Mainnet" is Rarimo's deployment on Gnosis Chain (chainId 100). Until
 * November 2026 it was Rarimo's own L2 (chainId 7368, https://l2.rarimo.com),
 * which has been shut down: its RPC, relayers, IPFS gateway and circuit CDN no
 * longer answer. The move changed the chain, every contract address and the
 * backend host — one host, https://do.rarimo.com, now serves both relayers
 * and IPFS. Values live in ./mainnet.json; source: rarimo/docs
 * `zk-passport/gnosis-deployment.mdx` and `freedom-tool/smart-contracts-reference.mdx`,
 * each address read on-chain on 2026-12-13.
 *
 * What differs from the L2, beyond addresses:
 * - No light registrator and no RegistrationSimple contract: every document
 *   registers through the heavy `Registration2.registerViaNoir` path.
 *   `registerSimpleContractAddress` is the zero address on purpose, so a call
 *   that reached the SDK's light path goes nowhere rather than to a stale one.
 * - Both voting contracts verify Noir proofs (`executeNoir` /
 *   `executeTD1Noir`) and the relayer serves `/v3/vote` only. The legacy
 *   Groth16 `vote(...)` entrypoint and `/v2/vote` do not exist.
 * - CertificatesSMT keys a DS certificate by `sha256(modulus) >> 8`.
 *
 * Q-Testnet (chainId 35443, https://rpc.qtestnet.org) keeps the legacy light
 * flow the SDK implements; its stage relayers were unreachable on 2026-12-13.
 *
 * The active network is chosen via NetworkContext (persisted to
 * AsyncStorage); the home screen, voting flow and Step 7 all read through
 * `getRarimeConfig(network)` / `getFreedomToolConfig(network)` so a switch
 * in Settings propagates without prop drilling.
 */

import i18n from 'i18next';

import mainnet from './mainnet.json';
import testnet from './testnet.json';

export type Network = 'testnet' | 'mainnet';

/** Default for fresh installs. Switched to Mainnet on 2026-05-22 once the
 * CNIe registration + voting paths were verified end-to-end. Settings → Dev
 * tools still lets the user flip to Testnet for debugging. */
export const DEFAULT_NETWORK: Network = 'mainnet';

// Q-Testnet (chainId 35443, light-registrator flow — currently broken for TD3)
export const RARIME_TESTNET_CONFIG = testnet.rarime;
export const FREEDOM_TOOL_TESTNET_CONFIG = testnet.freedomTool;

// Mainnet = Gnosis Chain (chainId 100) — the Noir / registerViaNoir flow.
export const RARIME_MAINNET_CONFIG = mainnet.rarime;
export const FREEDOM_TOOL_MAINNET_CONFIG = mainnet.freedomTool;

// Mainnet-only constants used by the registerViaNoir path (utils/register-via-noir.ts).
// On testnet we don't have a working heavy-path equivalent yet — the helper
// throws on testnet rather than silently switching.
export const MAINNET_REGISTRATION_CONTRACT_ADDRESS = mainnet.registrationContractAddress; // Registration2
export const MAINNET_CERT_POSEIDON_SMT_ADDRESS = mainnet.certPoseidonSmtAddress; // CertificatesSMT (CSCA tree root)

// Voting contracts registered in ProposalsState on Gnosis. A proposal names
// the contract allowed to cast votes on it, and each contract verifies one
// kind of proof — so the contract is what makes a proposal a passport
// proposal or an ID-card proposal.
export const MAINNET_BIO_PASSPORT_VOTING_ADDRESS = mainnet.bioPassportVotingAddress; // "TD3NoirVoting"
export const MAINNET_ID_CARD_VOTING_ADDRESS = mainnet.idCardVotingAddress; // "TD1NoirVoting"
export const MAINNET_CHAIN_ID = mainnet.chainId;

/** The registration relayer's own sender on Gnosis, read off its
 * `registerViaNoir` transactions to Registration2 (2026-12-09). Only ever the
 * `from` of an eth_call dry run (utils/relayer-simulation.ts), so a would-be
 * revert is observed from the address the real transaction would come from.
 * Public infrastructure, not a user. */
export const MAINNET_REGISTRATION_RELAYER_EOA = mainnet.registrationRelayerEoa;

// ---------------------------------------------------------------------------
// Per-network getters. These are the only things callers should reach for —
// the *_CONFIG constants above are implementation detail.
// ---------------------------------------------------------------------------
export const getRarimeConfig = (network: Network) =>
  network === 'mainnet' ? RARIME_MAINNET_CONFIG : RARIME_TESTNET_CONFIG;

export const getFreedomToolConfig = (network: Network) =>
  network === 'mainnet' ? FREEDOM_TOOL_MAINNET_CONFIG : FREEDOM_TOOL_TESTNET_CONFIG;

/** Block explorer base URL for the active network — used to deep-link a tx
 * hash in the verifier tab and in success screens. */
export const getExplorerTxBaseUrl = (network: Network) =>
  network === 'mainnet' ? mainnet.explorerTxBaseUrl : testnet.explorerTxBaseUrl;

/** Default proposal to load on the home screen when no specific one is
 * requested. Mainnet & testnet maintain independent proposal-id spaces; the
 * testnet id `236` was the QA one, mainnet's value comes from the FreedomTool
 * deployment. Either side may be overridden by a deep link param. */
export const getDefaultProposalId = (network: Network) =>
  network === 'mainnet' ? mainnet.defaultProposalId : testnet.defaultProposalId;

// Legacy alias for the testnet FreedomTool config (kept until call sites are
// migrated to getFreedomToolConfig(network)).
export const FREEDOM_TOOL_CONFIG = FREEDOM_TOOL_TESTNET_CONFIG;

export const PRIVATE_KEY_STORAGE_KEY = 'rarime_bjj_private_key';

/**
 * Retry wrapper for flaky RPC calls.
 * Retries up to `maxRetries` times with `delayMs` between attempts.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  { maxRetries = 2, delayMs = 3000, label = 'RPC call', onRetry }: {
    maxRetries?: number;
    delayMs?: number;
    label?: string;
    onRetry?: (attempt: number, maxAttempts: number, error: unknown) => void;
  } = {}
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        console.warn(
          `[withRetry] ${label} failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delayMs}ms...`,
          err
        );
        onRetry?.(attempt + 1, maxRetries + 1, err);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw lastError;
}

/**
 * Formats an unknown error into a user-facing message.
 */
export function formatRpcError(err: unknown): string {
  if (!(err instanceof Error)) return i18n.t('voting.errors.unexpected');

  const msg = err.message.toLowerCase();
  if (msg.includes('network') || msg.includes('fetch') || msg.includes('timeout'))
    return i18n.t('voting.errors.network');
  if (msg.includes('already registered') || msg.includes('duplicate'))
    return i18n.t('voting.errors.alreadyRegistered');
  if (msg.includes('already voted')) return i18n.t('voting.errors.alreadyVoted');
  if (msg.includes('403') || msg.includes('forbidden')) return i18n.t('voting.errors.forbidden');
  if (msg.includes('revert') || msg.includes('invalid_proof'))
    return i18n.t('voting.errors.verificationFailed');
  return i18n.t('voting.errors.generic');
}
