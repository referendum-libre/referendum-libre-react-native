import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, LayoutChangeEvent, Platform, Image, ScrollView, Alert, Linking, AppState } from 'react-native';
import NfcManager from 'react-native-nfc-manager';
import { createModalStyles, createStepSpecificStyles } from './styles';
import { useColors, Typography } from '@/constants/theme';
import { getRandomValues } from 'expo-crypto';
import { useTranslation } from 'react-i18next';
import { useDevMode } from '@/contexts/DevModeContext';
import { loadDevExamplePassportData } from '@/utils/dev-example-passport';
import { classifyScanError, scanErrorKey } from '@/utils/e-document/scan-error';
import {
  ANDROID_SCAN_TIMEOUT_MS,
  IOS_RETRY_COOLDOWN_MS,
  IOS_SAFETY_NET_MS,
  NFC_SCAN_TIMEOUT_MESSAGE,
} from '@/utils/e-document/nfc-timing';

// Dev shortcut: pretend the NFC scan succeeded by handing the parent the
// PassportData built from example-passport.json (gitignored). Loads at
// module scope so a missing fixture returns null once and the gated UI
// hides itself.
const DEV_EXAMPLE_PASSPORT_DATA = loadDevExamplePassportData();

interface Step6Props {
  containerWidth: number;
  mrzData?: {
    documentNumber: string;
    birthDate: string;
    expiryDate: string;
  } | null;
  /** The 6-digit CAN collected in Step 5 (CAN mode). When present it's
   * used as the PACE key and `mrzData` is not required; otherwise the
   * scan falls back to the MRZ-derived BAC key. */
  canData?: { can: string } | null;
  onAnalyze?: () => void;
  onNFCSuccess?: (data: any) => void;
  onNFCError?: () => void;
  onGoBack?: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
  /** True = scan a TD3 passport (scanDocument 'P', Type B + BAC). False
   * = scan a TD1 ID card (scanDocument 'I', Type A + PACE). Driven by
   * the selected proposal's voting contract via voting-flow.tsx. */
  isPassportFlow?: boolean;
}

const Step6: React.FC<Step6Props> = ({ containerWidth, mrzData, canData, onAnalyze, onNFCSuccess, onNFCError, onGoBack, onLayout, isPassportFlow = false }) => {
  const { t } = useTranslation();
  const docSfx = isPassportFlow ? 'passport' : 'idCard';
  const { devMode } = useDevMode();
  const colors = useColors();
  const modalStyles = createModalStyles(colors);
  const stepSpecificStyles = createStepSpecificStyles(colors);
  const [isScanning, setIsScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState("");
  const [scanStep, setScanStep] = useState(0);
  const [showRetry, setShowRetry] = useState(false);
  // iOS only: Retry stays disabled for a few seconds after a failure.
  const [retryCoolingDown, setRetryCoolingDown] = useState(false);
  // True when the heuristic below decides the user is holding a passport
  // instead of a French ID card (CNIe). The named state lets the UI render
  // a "please use your ID card" hint instead of a generic NFC error.
  const [passportDetected, setPassportDetected] = useState(false);
  const [debugError, setDebugError] = useState<string | null>(null);
  const [nativeLogs, setNativeLogs] = useState<string[]>([]);

  // Android camera2 teardown (from Step 5) can take 2-3s and shares NFC-controller
  // resources on some SoCs. Track when Step 6 mounted so we can enforce a minimum
  // gap before the NFC scan starts — prevents "Tag was lost" on the first APDU.
  const mountedAtRef = useRef<number>(Date.now());
  useEffect(() => { mountedAtRef.current = Date.now(); }, []);

  // NFC-disabled auto-retry: when the user taps "Open NFC settings" in the
  // dialog we surface below, we arm this ref. The AppState listener fires
  // when the app foregrounds; if NFC is now on, it re-invokes the scan via
  // the ref'd handler (kept fresh each render to avoid stale-closure bugs).
  const retryAfterNfcRef = useRef(false);
  const handleAnalyzePressRef = useRef<() => void>(() => {});

  // Listen to EDocument scan events
  useEffect(() => {
    let listeners: any[] = [];

    const setupEventListeners = async () => {
      try {
        const { EDocumentModuleListener, EDocumentModuleEvents } = await import('@/modules/e-document');

        listeners = [
          EDocumentModuleListener(EDocumentModuleEvents.RequestPresentPassport, () => {
            setScanStatus(t(`voting.step6PresentCard_${docSfx}`));
            setScanStep(1);
          }),
          EDocumentModuleListener(EDocumentModuleEvents.AuthenticatingWithPassport, () => {
            setScanStatus(t('voting.step6Authenticating'));
            setScanStep(2);
          }),
          EDocumentModuleListener(EDocumentModuleEvents.ReadingDataGroupProgress, () => {
            setScanStatus(t('voting.step6Reading'));
            setScanStep(3);
          }),
          EDocumentModuleListener(EDocumentModuleEvents.ActiveAuthentication, () => {
            setScanStatus(t('voting.step6ActiveAuth'));
            setScanStep(3);
          }),
          EDocumentModuleListener(EDocumentModuleEvents.SuccessfulRead, () => {
            setScanStatus(t('voting.step6ReadSuccess'));
            setScanStep(4);
          }),
          EDocumentModuleListener(EDocumentModuleEvents.ScanError, () => {
            setScanStatus(t('voting.step6ReadError'));
          }),
          EDocumentModuleListener(EDocumentModuleEvents.DebugLog, (event: unknown) => {
            const { message } = event as { message: string };
            console.log('[Step6/Native]', message);
            setNativeLogs((prev) => [...prev.slice(-40), message]);
          }),
        ];
      } catch (_error) {
        // Event listeners not available
      }
    };

    setupEventListeners();

    return () => {
      listeners.forEach(listener => {
        try {
          listener.remove();
        } catch (error) {
          // Ignore cleanup errors
        }
      });
    };
  }, []);

  // Keep the ref pointed at the latest closure so the AppState listener below
  // doesn't capture a stale reference (props/state changes between mount and
  // the time the user returns from Settings).
  useEffect(() => {
    handleAnalyzePressRef.current = handleAnalyzePress;
  });

  // Auto-retry the scan when the user enables NFC and returns to the app.
  // Armed only after they tap "Open NFC settings" in the dialog above —
  // background → foreground without going through that path is a no-op.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = AppState.addEventListener('change', async (next) => {
      if (next !== 'active' || !retryAfterNfcRef.current) return;
      const enabled = await NfcManager.isEnabled().catch(() => false);
      if (!enabled) return;
      retryAfterNfcRef.current = false;
      // Small delay so the foreground transition completes before we start
      // touching the NFC controller again.
      setTimeout(() => { handleAnalyzePressRef.current(); }, 200);
    });
    return () => sub.remove();
  }, []);

  const handleAnalyzePress = async () => {
    // Two ways in: the CAN entered in Step 5's CAN mode (PACE key), or the
    // MRZ scanned by the camera (BAC key). CAN wins when both are present.
    // Operational only — no PII: the CAN, documentNumber and DOB are all
    // chip-unlocking credentials, so only their presence is logged.
    const useCan = !!canData?.can;
    console.log(`[Step6] handleAnalyzePress called, key=${useCan ? 'CAN' : 'MRZ'} present=${useCan || !!mrzData}`);
    if (!useCan && !mrzData) {
      setScanStatus(t('voting.step6MissingMrz'));
      return;
    }

    // Android-only: pre-check that NFC is enabled. The native scan path
    // throws IllegalStateException with a French-only message when it's off,
    // which surfaces as a cryptic Step6 error after the user already went
    // through MRZ + camera. Catching it here lets us guide them to the
    // system NFC toggle and auto-retry when they return.
    if (Platform.OS === 'android') {
      let isOff = false;
      try {
        await NfcManager.start();
        isOff = !(await NfcManager.isEnabled());
      } catch (e) {
        // Couldn't determine state (e.g., no NFC hardware) — let the native
        // module's own error path surface a clearer message downstream.
        console.warn('[Step6] NFC pre-check failed:', e);
      }
      if (isOff) {
        Alert.alert(
          t('voting.step6NfcDisabledTitle'),
          t('voting.step6NfcDisabledMessage'),
          [
            { text: t('common.cancel'), style: 'cancel' },
            {
              text: t('voting.step6OpenNfcSettings'),
              onPress: async () => {
                retryAfterNfcRef.current = true;
                try {
                  await Linking.sendIntent('android.settings.NFC_SETTINGS');
                } catch {
                  // Fallback: open the app's own settings page. The user can
                  // still navigate from there.
                  await Linking.openSettings();
                }
              },
            },
          ],
        );
        return;
      }
    }

    // Scan NFC on the same screen for both platforms
    let scanStartedAt: number | undefined;
    try {
      setIsScanning(true);
      setPassportDetected(false);
      setScanStatus(t('voting.step6Init'));
      setNativeLogs([]);

      console.log('[Step6] Importing e-document module...');
      const eDocModule = await import('@/modules/e-document');
      const { scanDocument } = eDocModule;
      console.log('[Step6] scanDocument imported, type:', typeof scanDocument);

      // Generate random challenge for Active Authentication
      const challenge = getRandomValues(new Uint8Array(32));
      console.log('[Step6] Challenge generated, length:', challenge.length);

      // On Android, ensure at least 5s have elapsed since Step 6 mounted so the
      // camera2 session from Step 5 is fully torn down before NFC starts. On
      // some SoCs the NFC controller and camera DSP share resources; tapping
      // Analyze too quickly results in "Tag was lost" on the first APDU.
      if (Platform.OS === 'android') {
        const MIN_GAP_MS = 5000;
        const elapsed = Date.now() - mountedAtRef.current;
        const wait = Math.max(0, MIN_GAP_MS - elapsed);
        if (wait > 0) {
          setScanStatus(t('voting.step6Init'));
          await new Promise(resolve => setTimeout(resolve, wait));
        }
      }

      setScanStatus(t(`voting.step6Now_${docSfx}`));
      // Key material (CAN / documentNumber / dates) intentionally omitted —
      // logging it would leak the credentials that unlock the chip.
      console.log(`[Step6] Starting scanDocument type=${isPassportFlow ? 'P' : 'I'} key=${useCan ? 'CAN/PACE' : 'MRZ/BAC'}`);

      // 60 s on Android, 75 s on iOS (where CoreNFC's own 60 s sheet is the
      // real limit). The previous 30 s cut off healthy but slow PACE reads.
      scanStartedAt = Date.now();
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error(NFC_SCAN_TIMEOUT_MESSAGE)),
          Platform.OS === 'ios' ? IOS_SAFETY_NET_MS : ANDROID_SCAN_TIMEOUT_MS,
        );
      });

      // 'I' = TD1 ID card → PACE polling on Type A, the protocol French
      // CNIes use. 'P' = TD3 passport → Type B + BAC. The doc type is
      // driven by the selected proposal's voting contract upstream
      // (voting-flow.tsx → isPassportFlow prop). The key material is
      // whichever Step 5 mode produced it: CAN → PACE, MRZ → BAC.
      const scanPromise = scanDocument(
        isPassportFlow ? 'P' : 'I',
        useCan
          ? { can: canData!.can }
          : {
              documentNumber: mrzData!.documentNumber,
              dateOfBirth: mrzData!.birthDate,
              dateOfExpiry: mrzData!.expiryDate,
            },
        challenge,
      );

      // Clear the timeout as soon as the scan settles (success or error) so the
      // two outcomes can never be shown simultaneously.
      const result = await Promise.race([scanPromise, timeoutPromise]).finally(() => {
        clearTimeout(timeoutId);
      });
      console.log('[Step6] Scan result received, keys:', Object.keys(result as any));

      // Doc-type post-scan check. The NFC layer's wrong-doc heuristic above
      // catches the case where the chip rejects the wrong protocol (e.g.
      // PACE-IM error → ID card on passport flow). But if the chip *succeeds*
      // and returns a DG1 of the unexpected length — which happens when the
      // user manually entered an ID-card MRZ on a passport-only proposal, or
      // held the wrong document with valid MRZ — that heuristic doesn't fire.
      // Catch it here against the actual DG1 size: TD3 passport = 93 bytes,
      // TD1 ID card = 95 bytes. Without this gate the proof gets built off the
      // wrong DG1, then the relayer's gas estimate reverts ~30 s later with a
      // generic "Execution reverted" — confusing for the user and unrecoverable
      // because the identity is now bound to the wrong on-chain contract.
      // Fail closed unless DG1 is exactly the length expected for this flow.
      // This catches both the wrong-document case (e.g. an ID-card MRZ entered
      // for a passport-only proposal → dg1Len 95 instead of 93) AND a
      // missing/corrupt DG1 (len 0 or any other value). Either way, falling
      // through would build the proof off a bad DG1 and the relayer's gas
      // estimate reverts ~30 s later with a generic "Execution reverted".
      const dg1Len = (result as { dg1Bytes?: Uint8Array }).dg1Bytes?.length ?? 0;
      const expectedDg1Len = isPassportFlow ? 93 : 95;
      if (dg1Len !== expectedDg1Len) {
        const otherDocDg1Len = isPassportFlow ? 95 : 93;
        if (dg1Len === otherDocDg1Len) {
          // Genuine wrong-document swap (passport MRZ on an ID-card flow or vice
          // versa) → show the "wrong document" banner + restart-with-correct-doc.
          console.warn(
            `[Step6] doc-type mismatch: flow=${isPassportFlow ? 'passport' : 'idCard'} but chip dg1Len=${dg1Len}`,
          );
          setPassportDetected(true);
          setScanStatus('');
        } else {
          // Any other DG1 length (0 / missing / corrupt) is NOT a wrong-document
          // case — surface a generic read error and keep the normal retry CTA
          // (don't set passportDetected, which hides the analyze/retry button).
          console.warn(
            `[Step6] unexpected DG1 length: expected=${expectedDg1Len} got=${dg1Len}`,
          );
          setScanStatus(t('voting.step6ReadError'));
        }
        setIsScanning(false);
        setShowRetry(true);
        return;
      }

      setScanStatus(t('voting.step6ReadSuccess'));
      setIsScanning(false);
      setShowRetry(false);

      if (onNFCSuccess) {
        setTimeout(() => { onNFCSuccess(result); }, 500);
      }
    } catch (error: any) {
      console.error('[Step6] NFC scan error:', error);
      const errorDetails = JSON.stringify({ message: error.message, code: error.code, name: error.name, stack: error.stack?.substring(0, 300) });
      console.error('[Step6] Error details:', errorDetails);
      setDebugError(`${error.name || 'Error'}: ${error.message || 'unknown'}\n\nCode: ${error.code || 'none'}\n\nInfo: ${JSON.stringify(error.userInfo || error.nativeError || {})}\n\nStack: ${error.stack?.substring(0, 200) || 'none'}`);

      // Classify on the raw native text, not the French rewrite:
      // modules/e-document/index.ts replaces the message before we see it,
      // consuming the tokens that identify the failure and adding misleading
      // ones. The rules live in utils/e-document/scan-error.ts and
      // wrong-document.ts.
      const elapsedMs = scanStartedAt !== undefined ? Date.now() - scanStartedAt : undefined;
      const kind = classifyScanError({
        raw: error?.nativeMessage || error?.message || '',
        hasSpecificMessage: error?.hasSpecificMessage === true,
        code: error?.code,
        flow: isPassportFlow ? 'passport' : 'idCard',
        elapsedMs,
      });
      // Closed vocabulary: the kind and a duration, never the native text.
      console.log(`[Step6] scan failed kind=${kind}${elapsedMs !== undefined ? ` +${elapsedMs}ms` : ''}`);
      setIsScanning(false);

      // The native module reports a bad key of either kind under the legacy
      // `InvalidMRZKey` name — name whichever one the user actually entered
      // before routing them back to Step 5 to correct it.
      if (kind === 'invalidMrz') {
        setScanStatus(t(useCan ? 'voting.step6InvalidCan' : 'voting.step6InvalidMrz'));
        if (onGoBack) { setTimeout(() => { onGoBack(); }, 1500); }
        return;
      }

      // iOS: a retry within a second or two of a dying CoreNFC session fails
      // at once with an "unexpected error". Offer Retry only after a pause.
      const offerRetry = () => {
        if (Platform.OS !== 'ios') {
          setShowRetry(true);
          return;
        }
        setRetryCoolingDown(true);
        setShowRetry(true);
        setTimeout(() => setRetryCoolingDown(false), IOS_RETRY_COOLDOWN_MS);
      };

      // A guess from the error text that the user held the other document
      // type for this flow (the DG1-length check above is the proof).
      if (kind === 'wrongDocument') {
        setPassportDetected(true);
        setScanStatus('');
        offerRetry();
        return;
      }

      offerRetry();

      if (kind === 'userCancelled') {
        // The person tapped Cancel on the iOS sheet: nothing went wrong.
        setDebugError(null);
        setScanStatus(t('voting.step6Cancelled'));
        return;
      }
      if (kind === 'translated' || (kind === 'canRejected' && !useCan)) {
        // The module's own French text names the cause (and, for a refused
        // MRZ key, which fields to check).
        setScanStatus(error.message);
        return;
      }
      const key = scanErrorKey(kind, docSfx) ?? `voting.step6ReadFailed_${docSfx}`;
      setScanStatus(
        kind === 'timeout'
          ? t(key, { antenna: t(Platform.OS === 'ios' ? 'voting.step6AntennaIos' : 'voting.step6AntennaAndroid') })
          : t(key),
      );
    }
  };

  return (
    <View style={[{ width: containerWidth }]} onLayout={onLayout}>
      <View style={stepSpecificStyles.step6Container}>
        <Text style={stepSpecificStyles.step6Title}>{t(`voting.step6Title_${docSfx}`)}</Text>

        <View style={stepSpecificStyles.step6ImageContainer}>
          <Image
            source={require('@/assets/webp/step6-nfc.webp')}
            style={stepSpecificStyles.step6Image}
            resizeMode="contain"
          />
        </View>

        <Text style={{
          textAlign: 'center',
          marginTop: 12,
          marginBottom: 4,
          marginHorizontal: 16,
          fontSize: 14,
          color: colors.textSecondary || colors.text,
          opacity: 0.7,
        }}>
          {t(`voting.step6Instruction_${docSfx}`)}
        </Text>

        {passportDetected && (
          <View style={{
            backgroundColor: '#FEF3C7',
            borderRadius: 10,
            padding: 14,
            marginHorizontal: 16,
            borderLeftWidth: 4,
            borderLeftColor: '#F59E0B',
          }}>
            <Text style={{
              fontFamily: Typography.fontFamily.semibold,
              fontSize: 14,
              color: '#92400E',
              textAlign: 'center',
              marginBottom: 4,
            }}>
              {t(isPassportFlow ? 'voting.step6IdCardDetected' : 'voting.step6PassportDetected')}
            </Text>
            <Text style={{
              fontFamily: Typography.fontFamily.medium,
              fontSize: 13,
              color: '#92400E',
              textAlign: 'center',
              lineHeight: 18,
            }}>
              {t(isPassportFlow ? 'voting.step6UsePassportInstead' : 'voting.step6UseIdCardInstead')}
            </Text>
            {onGoBack && (
              <TouchableOpacity
                style={{
                  marginTop: 12,
                  paddingVertical: 10,
                  paddingHorizontal: 12,
                  borderRadius: 8,
                  backgroundColor: '#92400E',
                  alignItems: 'center',
                }}
                activeOpacity={0.8}
                onPress={() => {
                  setPassportDetected(false);
                  setShowRetry(false);
                  setScanStatus('');
                  onGoBack();
                }}
              >
                <Text style={{
                  fontFamily: Typography.fontFamily.semibold,
                  fontSize: 14,
                  color: '#FFFFFF',
                }}>
                  {t('voting.step6RestartWithCorrectDoc')}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {scanStatus && (
          <Text style={{
            textAlign: 'center',
            marginVertical: 8,
            fontSize: 14,
            color: scanStatus.includes('❌') ? colors.errorText : scanStatus.includes('✅') ? colors.successText : colors.text
          }}>
            {scanStatus}
          </Text>
        )}

        {isScanning && (
          <View style={{ marginHorizontal: 16, marginBottom: 12 }}>
            {/* Prominent reminder pinned just above the progress bar — the
                static step6Instruction_* text above is at 0.7 opacity and
                gets visually drowned out the moment the bar starts moving.
                The single most common scan failure ("Tag was lost") comes
                from the user lifting the document partway through; this
                line reads naturally while the bar is in motion. */}
            <Text style={{
              textAlign: 'center',
              marginBottom: 8,
              fontSize: 13,
              fontFamily: Typography.fontFamily.semibold,
              color: colors.text,
            }}>
              {t(`voting.step6KeepClose_${docSfx}`)}
            </Text>
            {/* Continuous progress bar. scanStep advances on native events:
                0 = pre-scan, 1 = chip detected (RequestPresentPassport),
                2 = PACE/BAC handshake done (AuthenticatingWithPassport),
                3 = reading data groups (ReadingDataGroupProgress /
                ActiveAuthentication), 4 = success. So 25/50/75/100 % feels
                accurate against the actual native milestones. */}
            <View style={{
              height: 8,
              backgroundColor: colors.border,
              borderRadius: 4,
              overflow: 'hidden',
            }}>
              <View style={{
                height: '100%',
                width: `${(scanStep / 4) * 100}%`,
                backgroundColor: colors.successText,
                borderRadius: 4,
              }} />
            </View>
            <Text style={{
              textAlign: 'center',
              marginTop: 6,
              fontSize: 11,
              color: colors.textSecondary || colors.text,
              opacity: 0.7,
            }}>
              {Math.round((scanStep / 4) * 100)}%
            </Text>
          </View>
        )}

        {devMode && debugError && (
          <View style={{
            backgroundColor: colors.errorBackground,
            borderRadius: 8,
            padding: 10,
            marginHorizontal: 16,
            marginBottom: 8,
          }}>
            <Text selectable style={{
              fontFamily: Typography.fontFamily.mono,
              fontSize: 10,
              color: colors.errorText,
            }}>
              {debugError}
            </Text>
          </View>
        )}

        {devMode && nativeLogs.length > 0 && (
          <View style={{
            backgroundColor: colors.errorBackground,
            borderRadius: 8,
            padding: 10,
            marginHorizontal: 16,
            marginBottom: 8,
            maxHeight: 180,
          }}>
            <ScrollView>
              <Text selectable style={{
                fontFamily: Typography.fontFamily.mono,
                fontSize: 10,
                color: colors.errorText,
              }}>
                {nativeLogs.join('\n')}
              </Text>
            </ScrollView>
          </View>
        )}

        <View style={stepSpecificStyles.step6ButtonContainer}>
          {/* Hide the analyze/retry button when a doc-type mismatch is
              detected — retrying the NFC scan with the same MRZ would just
              hit InvalidMRZKey or re-scan the same wrong chip. The only
              valid action is the "Recommencer avec le bon document" button
              inside the warning banner above, which routes back to MRZ
              entry so the user can input the proper data for the right
              document type. */}
          {!passportDetected && (
            <TouchableOpacity
              style={[stepSpecificStyles.step6Button, (isScanning || retryCoolingDown) && { opacity: 0.5 }]}
              activeOpacity={0.8}
              onPress={() => { setShowRetry(false); setPassportDetected(false); setDebugError(null); setScanStep(0); setScanStatus(''); handleAnalyzePress(); }}
              disabled={isScanning || retryCoolingDown}
            >
              <Text style={stepSpecificStyles.step6ButtonText}>
                {isScanning ? t('voting.step6Scanning') : showRetry ? t('common.retry') : t('common.analyze')}
              </Text>
            </TouchableOpacity>
          )}
          {devMode && DEV_EXAMPLE_PASSPORT_DATA && !isScanning && (
            <TouchableOpacity
              style={{
                marginTop: 12,
                paddingVertical: 14,
                borderRadius: 8,
                alignItems: 'center',
                borderWidth: 1,
                borderColor: colors.errorText,
              }}
              activeOpacity={0.8}
              onPress={() => onNFCSuccess?.(DEV_EXAMPLE_PASSPORT_DATA)}
            >
              <Text style={{
                fontSize: 14,
                fontWeight: '600',
                color: colors.errorText,
              }}>
                Dev : skip NFC (use example passport) →
              </Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    </View>
  );
};

export default Step6;
