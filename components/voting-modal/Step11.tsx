import React, { useState, useEffect, useRef } from 'react';
import { View, Text, LayoutChangeEvent, Dimensions } from 'react-native';
import LottieView from 'lottie-react-native';
import { createStepSpecificStyles } from './styles';
import { useColors, Typography } from '@/constants/theme';
import { formatRpcError, getFreedomToolConfig, type Network } from '@/constants/rarimo/config';
import type { ProposalInfo, Rarime, RarimePassport, FreedomTool } from '@rarimo/rarime-rn-sdk';
import { useTranslation } from 'react-i18next';
import { Buffer } from 'buffer';
import { ensureCircuitsReady } from '@/utils/circuit-preload';
import {
  BOUND_RECHECK_ATTEMPTS,
  BOUND_RECHECK_DELAY_MS,
  clearOutcome,
  decideAfterPost,
  decideBeforeAttempt,
  voteAttemptKey,
} from '@/utils/vote-attempt';
import { docTypeFromDg1 } from '@/utils/passport-key-db';
import {
  checkVoteEligibility,
  documentOfContract,
  refusalMessageKey,
} from '@/utils/vote-eligibility';
import { waitForVoteReceipt } from '@/utils/vote-confirmation';
import { isServiceUnavailableError } from '@/utils/relayer-errors';
import { isStorageFullError } from '@/utils/storage-errors';

// voting-flow's sliding container chain has no defined height on iOS
// (flex: undefined in styles.ts) so `height: '100%'` on a slide collapses
// to 0 — the LottieView spinner and status text end up stacked around y=0.
// Use a concrete minHeight on both platforms instead.
const SLIDE_MIN_HEIGHT = Math.round(Dimensions.get('window').height * 0.75);

interface Step11Props {
  containerWidth: number;
  isActive?: boolean;
  /** `confirmed` reflects the on-chain receipt: true = mined with status 1,
   * false = submitted but not yet confirmed (Step12 shows a neutral pending
   * message rather than a definitive success). A reverted tx never calls this
   * — it routes to onError instead. */
  onSuccess?: (txHash: string, confirmed: boolean) => void;
  onError?: (reason?: string, error?: unknown) => void;
  onLayout?: (event: LayoutChangeEvent) => void;
  freedomTool?: FreedomTool;
  rarime?: Rarime;
  passport?: RarimePassport;
  proposalInfo?: ProposalInfo;
  answerIndex?: number;
  /** Active network from NetworkContext. Used for the receipt read and to
   * key the attempt; the vote path itself is the same on both networks
   * (freedomTool.submitProposal, which routes by the proposal's voting
   * contract and the document's DG1). */
  network?: Network;
}

const Step11: React.FC<Step11Props> = ({
  containerWidth,
  isActive,
  onSuccess,
  onError,
  onLayout,
  freedomTool,
  rarime,
  passport,
  proposalInfo,
  answerIndex,
  network = 'testnet',
}) => {
  const { t } = useTranslation();
  const colors = useColors();
  const stepSpecificStyles = createStepSpecificStyles(colors);
  const [statusText, setStatusText] = useState('');
  const hasCalledCallback = useRef(false);
  const isSubmitting = useRef(false);
  const [hasStarted, setHasStarted] = useState(false);

  // The Groth16 mainnet path (TD3 only) bypasses the SDK entirely; every
  // other path needs freedomTool. Default isTd3=false until passport loads
  // so we don't drop the freedomTool requirement prematurely.
  const isTd3Doc = !!passport && passport.dataGroup1.length === 93;
  // Used to suffix doc-type-aware translation keys (step11MissingData,
  // step9ErrorDescription). When `passport` hasn't loaded yet, fall back to
  // the ID-card variant — the strings only show up after the user has
  // entered Step 11 so passport is virtually always populated by then.
  const docSfx = isTd3Doc ? 'passport' : 'idCard';
  const canSubmitReal =
    freedomTool && rarime && passport && proposalInfo && answerIndex !== undefined;

  useEffect(() => {
    if (isActive && !hasStarted) {
      setHasStarted(true);
      hasCalledCallback.current = false;
      isSubmitting.current = false;
      setStatusText(t('voting.step11Preparing'));
    } else if (!isActive && hasStarted) {
      // Same race as Step 7 — see that file's comment. Don't clear the
      // ref guards on deactivation; the submit effect would otherwise re-fire
      // in the same commit and trigger a duplicate vote-submit.
      setHasStarted(false);
    }
  }, [isActive, hasStarted]);

  // Fallback: if the required refs somehow never arrive, fail after a
  // generous timeout instead of waiting forever.
  useEffect(() => {
    if (!hasStarted || hasCalledCallback.current) return;
    if (canSubmitReal) return;
    const timer = setTimeout(() => {
      if (hasCalledCallback.current || canSubmitReal) return;
      hasCalledCallback.current = true;
      const msg = t(`voting.step11MissingData_${docSfx}`);
      // This fires when the user reached the vote step WITHOUT the NFC scan /
      // registration refs (see the #54 step-skip reports). Log it (this path
      // was previously silent) and pass the localized reason through so
      // Step12Error shows "scannez d'abord votre document" instead of the
      // meaningless "Unknown vote error".
      console.warn('[Step11] missing-data timeout (15s) — rarime/passport/proposal refs never arrived');
      setStatusText(msg);
      onError?.(msg);
    }, 15000);
    return () => clearTimeout(timer);
  }, [hasStarted, canSubmitReal, onError, t]);

  useEffect(() => {
    if (!hasStarted || hasCalledCallback.current || isSubmitting.current) return;

    // Same wait pattern as Step 7: refs may be populated asynchronously by
    // voting-flow's init. Only hard-fail with "missing data" if they never
    // arrive (see timeout below).
    if (!canSubmitReal) return;

    isSubmitting.current = true;
    (async () => {
      // Gate "success" on the on-chain receipt, NOT on the relayer ACK. The
      // relayer returns a tx hash the moment it broadcasts; a tx that later
      // reverts (identity registered after the proposal cutoff, failed proof,
      // used nullifier) still has a hash and decodable vote calldata. Poll the
      // receipt: status 1 → success; status 0 → surface as an error (vote NOT
      // registered); still-pending at timeout → optimistic success flagged
      // unconfirmed so Step12 shows a neutral "awaiting confirmation" message.
      // One key per (network, proposal, document): if an earlier attempt's
      // answer was lost, the chain is asked before anything is sent again.
      const outcomeKey = voteAttemptKey(
        network,
        String(proposalInfo!.id),
        String(passport!.getPassportHash()),
      );
      const readAlreadyVoted = () => freedomTool!.isAlreadyVoted(proposalInfo!, rarime!);
      // The vote is on chain but its transaction id never reached the phone.
      const finishPending = () => {
        hasCalledCallback.current = true;
        console.log('[Step11] vote found on chain after a lost answer: confirmation pending');
        onSuccess?.('', false);
      };

      const confirmAndFinish = async (txHash: string) => {
        hasCalledCallback.current = true;
        clearOutcome(outcomeKey);
        setStatusText(t('voting.step11Confirming'));
        try {
          const { JsonRpcProvider } = await import('ethers');
          const rpcUrl = getFreedomToolConfig(network).api.votingRpcUrl;
          const outcome = await waitForVoteReceipt(new JsonRpcProvider(rpcUrl), txHash);
          if (outcome === 'reverted') {
            console.warn('[Step11] vote tx reverted on-chain:', txHash);
            onError?.(t('voting.voteNotRegistered'));
            return;
          }
          onSuccess?.(txHash, outcome === 'success');
        } catch (confirmErr: any) {
          // Couldn't read the receipt (RPC down). Don't claim failure on a tx
          // that may well have succeeded — show optimistic + unconfirmed.
          console.warn('[Step11] receipt confirmation failed:', confirmErr?.message ?? confirmErr);
          onSuccess?.(txHash, false);
        }
      };

      try {
        // ----------------------------------------------------------------
        // One vote path for every document and network:
        // freedomTool.submitProposal(). The SDK sends the vote to the
        // contract the proposal names (proposal.sendVoteContractAddress) and
        // picks the circuit and entry point from the chip's DG1:
        //
        //   passport (93 B) → bundled query_identity_td3 → executeNoir
        //   ID card  (95 B) → downloaded query_identity  → executeTD1Noir
        //
        // A proposal is for one document type. Voting with the other type
        // is refused by the contract; Step 9 should not offer it.
        // ----------------------------------------------------------------
        // Local refusal before anything is proved or sent: wrong document
        // for this proposal, closed dates, nationality outside the whitelist.
        const scannedDocument = docTypeFromDg1(passport!.dataGroup1);
        if (scannedDocument) {
          const verdict = checkVoteEligibility(proposalInfo!, scannedDocument, {
            network,
            citizenship: passport!.getMRZData().issuingCountry,
          });
          if (!verdict.ok) {
            console.log(`[Step11] proposal #${proposalInfo!.id} refused locally before the proof: ${verdict.reason}`);
            hasCalledCallback.current = true;
            const msg = t(
              refusalMessageKey(
                verdict.reason,
                documentOfContract(network, proposalInfo!.sendVoteContractAddress),
              ),
            );
            setStatusText(msg);
            onError?.(msg);
            return;
          }
        }

        const before = await decideBeforeAttempt({ key: outcomeKey, read: readAlreadyVoted });
        if (before === 'success-pending') {
          finishPending();
          return;
        }
        if (before === 'still-unknown') {
          console.log('[Step11] previous vote outcome still unknown: not sending again');
          hasCalledCallback.current = true;
          const msg = t('voting.errors.voteOutcomeUnknown');
          setStatusText(msg);
          onError?.(msg);
          return;
        }

        const ft = freedomTool!;
        const r = rarime!;
        const p = passport!;
        const proposal = proposalInfo!;
        const ai = answerIndex!;
        // Pre-check: already voted?
        setStatusText(t('voting.step11Preparing'));
        const alreadyVoted = await ft.isAlreadyVoted(proposal, r);
        if (alreadyVoted) {
          console.log('[FreedomTool] Step11: Already voted on this proposal');
          hasCalledCallback.current = true;
          setStatusText(t(`voting.step9ErrorDescription_${docSfx}`));
          onError?.(t(`voting.step9ErrorDescription_${docSfx}`));
          return;
        }

        // Make sure the Noir trusted setup + circuit bytecode are on disk
        // before calling submitProposal. Normally preloaded on the home
        // screen, but surface progress here as a fallback so the user
        // isn't staring at a silent spinner for several minutes.
        try {
          await ensureCircuitsReady((p) => {
            if (p.stage === 'trusted-setup' || p.stage === 'bytecode') {
              const percent = Math.max(0, Math.min(100, Math.round(p.overallPercent * 100)));
              setStatusText(t('voting.step11DownloadingData', { percent }));
            } else if (p.stage === 'checking') {
              setStatusText(t('voting.step11FinalizingData'));
            }
          });
        } catch (dlErr: any) {
          console.error('[FreedomTool] Step11: Circuit preload failed:', dlErr);
          hasCalledCallback.current = true;
          const msg = t('voting.step11DownloadFailed');
          setStatusText(msg);
          onError?.(msg, dlErr);
          return;
        }

        setStatusText(t('voting.step11GeneratingProof'));
        const mrzData = p.getMRZData();
        const citizenshipHex = BigInt("0x" + Buffer.from(mrzData.issuingCountry).toString("hex")).toString();
        console.log(`[FreedomTool] Step11: Submitting vote...`);
        console.log(`[FreedomTool] Step11: proposal=#${proposal.id} "${proposal.title}"`);
        // answerIndex / variant intentionally NOT logged — anonymous vote.
        // SECURITY: `issuingCountry` is a 3-letter country code (too short
        // for the digit-length filter); the redaction labels catch
        // `citizenship` but the trailing `(FRA)` in parens would still
        // leak the country. Gate the per-user nationality dump out of
        // release builds entirely. The citizenshipWhitelist + selector +
        // sendVoteContract are properties of the proposal, not the
        // voter, and are safe to keep.
        if (__DEV__) {
          console.log(`[FreedomTool] Step11: citizenshipMask=${citizenshipHex} (${mrzData.issuingCountry})`);
        }
        console.log(`[FreedomTool] Step11: citizenshipWhitelist=[${proposal.criteria.citizenshipWhitelist.map(String).join(', ')}]`);
        console.log(`[FreedomTool] Step11: selector=${proposal.criteria.selector}, sendVoteContract=${proposal.sendVoteContractAddress}`);

        // Pre-flight eligibility via the SDK's own check. This looks at voting
        // period and already-voted — it does NOT compare passport.issueTimestamp
        // to criteria.timestampUpperbound, because the SDK's buildQueryProofParams
        // deliberately bypasses that bound (UINT64_MAX-1) for recently re-registered
        // identities so they can still vote on open proposals.
        const now = new Date();
        const two = (n: number) => String(n).padStart(2, '0');
        const attemptDate =
          two(now.getUTCFullYear() % 100) + two(now.getUTCMonth() + 1) + two(now.getUTCDate());
        try {
          await ft.verify(proposal, p, r, attemptDate);
        } catch (vErr: any) {
          console.warn('[Step11] SDK verify() rejected:', vErr?.message);
          throw vErr;
        }

        // No withRetry here on purpose: submitProposal runs the full ~3–5 min
        // proof generation. Retrying a failure re-runs the whole thing and on
        // Android tends to leave the HTTP stack in a worse state (see logs
        // showing JsonRpcProvider "failed to detect network" after repeated
        // FileSystemLegacyModule aborts). Surface the error; let the user
        // retry from a clean slate.
        const txHash = await ft.submitProposal({
          answers: [ai],
          proposalInfo: proposal,
          rarime: r,
          passport: p,
          // One UTC date for the whole attempt: the age check, the proof and
          // the calldata all use it. The contract requires it within 24 h of
          // the block time, in UTC — a local date behind UTC reverted.
          currentDate: attemptDate,
        });

        console.log('[FreedomTool] Step11: Vote TX hash:', txHash);
        await confirmAndFinish(txHash);
      } catch (err: any) {
        console.error('[FreedomTool] Step11: Vote error:', err);
        console.error('[FreedomTool] Step11: Error details:', JSON.stringify({ message: err?.message, code: err?.code, data: err?.data, status: err?.status }, null, 2));
        hasCalledCallback.current = true;
        const msg = err?.message || '';
        // The SDK tags every failure after the POST left the phone. With no
        // HTTP status the answer was lost (network, or the 90 s bound): the
        // vote may be on chain. Ask the chain; never send a second time.
        if (err?.votePostSent && err?.status === undefined) {
          const boundFired = !!err?.votePostBoundFired;
          setStatusText(t('voting.step11Confirming'));
          const decision = await decideAfterPost({
            key: outcomeKey,
            outcomeUnknown: true,
            read: readAlreadyVoted,
            // A bound that fired means the relayer is still working: re-read
            // over a window instead of once at the worst moment.
            ...(boundFired
              ? { recheck: { attempts: BOUND_RECHECK_ATTEMPTS, delayMs: BOUND_RECHECK_DELAY_MS } }
              : {}),
          });
          if (decision.kind === 'success-pending') {
            finishPending();
            return;
          }
          const unknownMsg = t('voting.errors.voteOutcomeUnknown');
          setStatusText(unknownMsg);
          onError?.(unknownMsg, err);
          return;
        }
        let errorMsg: string;
        // Messages thrown by freedomTool.verify()
        if (msg.includes('already voted') || msg.includes('User has already voted')) {
          errorMsg = t(`voting.step9ErrorDescription_${docSfx}`);
        } else if (msg.startsWith('[VOTE_INELIGIBLE]')) {
          // The message after the prefix is already user-facing — strip the
          // marker and display verbatim.
          errorMsg = msg.replace('[VOTE_INELIGIBLE]', '').trim();
        } else if (msg.includes('Voting has not started')) {
          errorMsg = t('voting.step11VotingNotStarted');
        } else if (msg.includes('Voting has ended')) {
          errorMsg = t('voting.step11VotingEnded');
        } else if (isStorageFullError(err)) {
          // Disk-full / OOM (e.g. ENOSPC on the 757 MB zkey download, or
          // witnesscalc OOM on low-RAM devices) — device problem, "try later"
          // would be wrong advice. Checked before the service-down branch.
          errorMsg = t('voting.errors.deviceStorageFull', {
            defaultValue:
              "Espace de stockage insuffisant sur votre appareil. Le vote nécessite le téléchargement d'environ 1 Go de données cryptographiques. Libérez de l'espace puis réessayez.",
          });
        } else if (isServiceUnavailableError(err)) {
          // 5xx / network / timeout from the vote relayer or RPC (e.g. the
          // 2026-06-11 nginx "502 Bad Gateway" on /v2/vote). Server-side and
          // transient: show an honest "service unavailable, retry later"
          // instead of formatRpcError's generic text or raw nginx HTML.
          // Checked BEFORE the pairing heuristic: its `execution reverted +
          // failed to estimate gas` arm targets the relayer 400 (a 4xx, which
          // isServiceUnavailableError deliberately does not match).
          errorMsg = t('voting.errors.votingServiceUnavailable', {
            defaultValue:
              "Le service de vote est temporairement indisponible. Votre vote n'a pas été enregistré. Réessayez plus tard.",
          });
        } else if (
          // 0xd71fd263 = PAIRING_FAILED from BaseUltraVerifier. The on-chain
          // pairing check rejected the Noir proof. Known Android-only issue:
          // the bundled noir.aar prover produces proofs that don't match the
          // deployed verifier. Not recoverable from the app layer — surface
          // a precise error so the user can report it.
          //
          // The SDK does a local static-call first (logs "0xd71fd263"
          // explicitly) but still POSTs to the relayer, which 400s with
          // "execution reverted" / "failed to estimate gas". By the time
          // the error reaches us, the selector has been laundered into the
          // relayer's HTTP body, so we also match that wording — an Android
          // build that survives `verify()` but fails `eth_estimateGas` is
          // virtually always the same prover/verifier mismatch.
          msg.includes('0xd71fd263') ||
          msg.includes('PAIRING_FAILED') ||
          msg.toLowerCase().includes('pairing_failed') ||
          (msg.includes('execution reverted') && msg.includes('failed to estimate gas'))
        ) {
          errorMsg = t('voting.step11ProverIncompatible');
        } else {
          errorMsg = formatRpcError(err);
        }
        setStatusText(errorMsg);
        onError?.(errorMsg, err);
      }
    })();
  }, [hasStarted, canSubmitReal, freedomTool, rarime, passport, proposalInfo, answerIndex, onSuccess, onError]);

  return (
    <View style={[{ width: containerWidth, minHeight: SLIDE_MIN_HEIGHT }]} onLayout={onLayout}>
      <View style={stepSpecificStyles.step11Container}>
        <LottieView
          source={require('@/assets/animations/loading.json')}
          style={stepSpecificStyles.step11Loading}
          autoPlay
          loop
        />

        <Text style={{
          fontFamily: Typography.fontFamily.medium,
          fontWeight: Typography.fontWeight.medium,
          fontSize: Typography.fontSize.small,
          color: colors.text,
        }}>
          {statusText}
        </Text>
      </View>
    </View>
  );
};

export default Step11;
