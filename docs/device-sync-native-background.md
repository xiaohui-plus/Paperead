# Native mobile background sync v2

The native task is independent of the WebView. It exchanges sealed v2 event envelopes with the existing **fixed HTTPS Paperead relay**, without opening or decrypting the PDF, note, or group AES key. It is enabled only after pairing and only while the cloud relay option is enabled. LAN-only operation and pauses cancel the native queue; a change of pairing replaces the old queue.

* Android: system JobScheduler, periodic >= 15 minutes and a network-constrained opportunistic job after new pending envelopes. The persisted job has no foreground notification, wake-lock hack or battery exemption; Doze, process restrictions and vendor battery policy may defer it.
* iOS: BGTaskScheduler + BGAppRefreshTaskRequest with the permitted identifier in Info.ios.plist and launch handler registered before the app launch sequence. The OS decides when to run refresh; no fixed 15-minute guarantee. Explicit force-quit and disabled Background App Refresh can prevent execution.
* Native storage: private no-backup App Support files (Android noBackupFilesDir/AtomicFile; iOS Application Support excluded from backup, protected until first unlock). Only group/device identifiers, HMAC verifier, cursors and already-encrypted wire events are staged. Raw AES key, PDF originals, model settings and credentials are not exported to the relay.
* HMAC protocol: fresh Unix timestamp and nonce, SHA256 actual request bytes, existing v2 proof canonicalization; no redirects, no arbitrary relay host. Native tasks fetch **events** and persist before progressing their own cursor, never acknowledge relay compaction. Foreground reimports and persists JS state before confirming native receipts and performs normal relay ACK with the regular JS cursor. Duplicate delivery uses existing v2 IDs and server idempotence.
* Native background is for event metadata (folders, notes, tags/progress, document manifests); large original PDF encrypted chunk preparation, direct LAN and P2P WebRTC file transport still use the foreground path. Explicitly ephemeral outgoing envelopes are excluded so stale RTC traffic isn't initiated by background tasks. Already-running native requests can finish in flight when a pause arrives, but no new requests are initiated for a replaced/disabled pairing.

## Build/verification

- Android debug build: use isolated checkout, set debug `applicationIdSuffix = ".syncdebug"` to avoid replacing an installed app, then `npx tauri android build --debug --apk --target aarch64`. Tauri may regenerate the Gradle application ID; if so, repackage the already-built native library with the Gradle debug task. Always inspect the final binary with aapt/apksigner before installation; never install a debug package using the production ID.
- iOS: `npx tauri ios init` and `npx tauri ios build --debug` on signing-capable Mac with Xcode. Check resulting application Info.plist contains UIBackgroundModes/fetch and BGTaskSchedulerPermittedIdentifiers/com.paperead.desktop.sync-refresh (do not manually remove the generated config).
- `node --test tests/sync_v2_background.test.cjs` validates bridge filtering (only eligible ciphertext), serialization, pause, unsupported builds, and confirmation boundary.

## Real-device test checklist (synthetic pairing only)

1. Install the independent debug build. Pair synthetic desktop/mobile devices and send a folder/note event, without loading the user's library.
2. Inspect Android `adb shell dumpsys jobscheduler` (restrict output to application/job IDs 203501 and 203502). Confirm cloud-disabled/unpaired configurations schedule neither job.
3. Background app with Home, then screen off. From paired desktop emit a synthetic metadata event; allow OS scheduling, or manually trigger the registered Android JobScheduler with `adb shell cmd jobscheduler run -f com.paperead.desktop.syncdebug 203501` to check the execution path (forced trigger is not proof of natural scheduling).
4. Reopen app, confirm incoming folder/note appears and no duplicate or lost edits; pause/resume and re-run. Repeat with hotspot and network switching; inspect signed relay event IDs only, not private content or keys.
5. On physical iOS, enable Background App Refresh, observe natural OS launch and receipt; Xcode system task simulation may separately exercise callback. Verify expiration cancellation, sleep after first unlock, network loss and pause. Device force-stop/force-quit is only checked for graceful recovery on relaunch, not presented as continuous background operation.

## Physical Android verification (2026-12-27)

Tested on OPPO Find X7 (PHZ110), Android 16, using an isolated, debug-signed ARM64 APK with package `com.paperead.desktop.syncdebug`.

- Paired the actual Android app with a synthetic HTTPS relay group; verified the native private queue and periodic JobScheduler registration.
- Real phone hotspot: the desktop was connected to the phone hotspot. The phone issued authenticated v2 protocol requests over its hotspot interface (not ADB reverse); AES-GCM test chunks of 1 MiB each direction were downloaded/uploaded and decrypted exactly. Measured end-to-end diagnostic times were 0.38 s and 0.87 s (includes ADB diagnostic read/write overhead). This verifies the physical LAN protocol/data path; UI file-transfer behavior was separately verified in browser integration.
- Created a synthetic folder from the desktop-side fixture. With the app backgrounded and the physical phone in Dozing, triggered the registered periodic job using the OS job command. It fetched the exact encrypted event into the persisted native inbox while the phone was still Dozing. After unlock/resume, the real app displayed the new folder; the native receipt was removed only after foreground persistence.
- UI pause canceled both JobScheduler IDs (203501 and 203502) and removed the private native queue. All synthetic groups were deleted; no authentic user library was accessed or changed.
- The forced JobScheduler trigger verifies the native execution path during real screen-off state, not that Android/ColorOS will naturally schedule every 15 minutes. Natural long-duration battery/vendor scheduling, background-original-file transfer, and iOS Xcode/physical-device validation remain separate tests.
