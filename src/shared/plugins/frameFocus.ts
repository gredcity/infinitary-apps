/**
 * The Blink feature that makes Chromium honour FRAME_ALLOW's policy, still
 * experimental in Electron 43: the main process turns it on for every
 * renderer before the app is ready (src/main/app.ts). Without it Chromium
 * ignores the policy and a frame's script takes focus whenever it likes.
 */
export const FRAME_FOCUS_BLINK_FEATURE = "BlockingFocusWithoutUserActivation";
