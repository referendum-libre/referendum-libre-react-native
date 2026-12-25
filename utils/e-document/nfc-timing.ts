/**
 * Timing of one NFC chip read (Step 6).
 *
 * The watchdog used to be 30 s on both platforms. A French ID card read over
 * PACE with a slow first contact regularly needs longer, so healthy reads were
 * cut off and reported as failures.
 */

/** Message of the error the Step 6 watchdog rejects with. */
export const NFC_SCAN_TIMEOUT_MESSAGE = 'NFC scan timeout';

/** iOS: CoreNFC closes its own sheet after 60 s. This is only a safety net
 * for a native call that never settles, so it sits above that. */
export const IOS_SAFETY_NET_MS = 75_000;

/** Android: no system sheet and no system limit — this is the only bound. */
export const ANDROID_SCAN_TIMEOUT_MS = 60_000;

/** iOS: Retry stays disabled this long after a failure. Starting a session
 * within a second or two of a dying CoreNFC session fails at once with an
 * "unexpected error", which read as a broken phone. */
export const IOS_RETRY_COOLDOWN_MS = 3_000;
