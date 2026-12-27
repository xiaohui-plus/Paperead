# Mobile launcher icons

Paperead keeps its original blue P mark. The Android launcher intentionally uses an opaque white background and independent padded foreground instead of resizing the entire raw mark to the full adaptive canvas.

- Android adaptive layers: 108 dp canvas; the system displays the central 72 dp. The mark is centered at 48 dp (about 67% of the visible tile), within Android's documented safe area. All five density buckets have matching foreground, legacy square, round and monochrome assets. API 26+ has adaptive and round resources; API 33+ adds the optional themed monochrome layer.
- Regenerate the Android resources from the transparent brand master with `python scripts/generate-android-launcher-icons.py` (Pillow required). Check the full output with `python scripts/generate-android-launcher-icons.py --check`. Commit the generated resources. Do not run generic `tauri icon` over these Android launcher layers before packaging; this is what makes the mark appear oversized in OEM masks.
- The iOS installation asset `src-tauri/icons/app-icon-white-1024.png` is already an opaque white 1024-square with approximately 62% optical mark sizing. Use that asset for the iOS AppIcon catalog when setting up Xcode. Do not embed Android's padded transparent foreground directly as the iOS icon. System mask appearance still requires real iOS verification.
- Windows desktop icons retain the existing transparent brand icon and sizes (small taskbar icons need sufficient visual weight).

Android reference: https://developer.android.com/develop/ui/compose/system/icon_design_adaptive
