# Paperead official HTTPS update distribution

This is a separate channel, not a change to the site's existing Node SSR download resolver.
The stable route may be created empty; a missing manifest must return HTTP 404, never an
HTML fallback or an unverified candidate. Existing Android crash protection remains active.
No official release is published by the candidate setup script.

## Layout

- Stable manifests: https://paperead.cn/updates/stable/latest.json and /updates/stable/android.json.
- Immutable versioned stable artifacts: /updates/stable/artifacts/vX.Y.Z/Paperead_X.Y.Z_...
  Keep files under /var/lib/paperead-updates-public/updates/stable/artifacts/, separate from
  all pre-release candidates. The exact manifest routes use try_files $uri =404;
  unknown paths and directory browsing are denied. No stable manifest or artifact is
  populated by the candidate-only setup.
- Test candidate paths: /updates/test/<explicitly whitelisted filename>, each mapped to
  a single file outside the public tree, under /var/lib/paperead-updates-private/.
  Nginx http_secure_link_module verifies a secret-suffixed digest of canonical URI and
  expiration before serving. The secret is generated from 256-bit randomness on the server,
  kept only in a root-readable include, never committed or printed. The valid link is a bearer
  capability: send it only to the owner and do not forward/share it. It expires in less than
  24 hours. Unauthenticated or tampered links are 403; properly signed expired links are 410.
  Unknown paths are 404. HTTPS only; no directory listing, no referrer, no-store, no access
  logs for the test route. The staging script schedules deletion of the exact private files
  after 24h if the host's transient timer is supported; expiration checks still protect them
  if the server reboots.

## Installation / rollover

install-candidate-channel.py is pinned to the exact test APK and installer names, sizes
and SHA-256s approved for this candidate, not to the old crashing release. Future test
rollover requires a fresh separately reviewed exact candidate manifest/whitelist, new random
signer and expiry; do not reuse a token or simply overwrite installed files. For the initial
installation:

1. Verify the production Nginx TLS vhost shape and existing state. Stage the approved APK,
   EXE and script in a newly created root-only /var/tmp/paperead-update-stage.* directory.
   Match exact digest and size, verify APK package/signer/ABI and Windows release signing
   requirements in the build pipeline. A candidate setup never modifies the stable manifest.
2. Script refuses existing target config/storage to avoid overwriting another deployment.
   It copies and rechecks candidates in a private root:nginx mode-0750 tree; files mode 0640.
   Backs up the site vhost under a private timestamped root directory, atomically installs
   separate HTTP/HTTPS includes, validates nginx -t, reloads without restarting unrelated
   services, verifies landing page and original Android 503 plus empty stable manifests,
   verifies unsigned 403, valid expired 410 and signed Range 206. If any check fails it restores
   original config and removes new includes before reloading. The private receipt is mode 0600
   and is not a public artifact; send only valid links to the owner.
3. From an external client, verify full permitted Range response and complete bytes SHA-256;
   never disclose the signer key, and keep bearer URLs out of shell history/logs. If download
   verification fails, keep stable empty and revoke the private links by removing their
   exact route or signer and reloading with prior backup. Do not publish a fallback candidate.

## Stable publication (separate owner-authorized release)

- Never copy from the test tree by wildcard. Select the exact release candidate after clean
  install and update-in-place real-device tests (including same Android signing identity).
- Produce signed Tauri installer metadata with the configured release signing key; never
  substitute or disable signature verification. Android manifest includes exact size,
  SHA-256, matching version and immutable arm64 APK URL. Android platform verifies the
  signed package on install/update. Versioned artifacts cannot overwrite existing released
  bytes. Keep Gitee/GitHub fallback for actual trusted manifests only and prevent downgrades.
- Stage versioned files outside the public tree first, compare hashes and signatures, then
  atomically install immutable stable artifacts. Verify public HTTPS Range and whole-file
  hash and that filename, version, size, URLs and all signatures match. Publish manifest(s)
  via atomic rename only after all referenced assets are verified; backup old manifest and
  retain prior immutable release files. If a publication is bad, atomically restore the
  prior manifest, not an unverified binary. The website's /download/android remains under
  its independent min-version/reachable-asset guard until the website resolver is updated to
  accept the validated stable manifest/channel; never reopen 0.2.50 merely to avoid 503.
- On a new stable channel, both manifests intentionally return 404 until an authorized
  release is published. A client should treat an absent trusted manifest as unavailable,
  not accept a test URL or HTML response. No changes to translation, sync, feedback or
  discovery services are needed.

Server storage alone is not an unlimited distribution budget: cap retained stable versions,
check disk and outbound bandwidth, honor provider transfer limits. For large-scale downloads,
use a first-party controlled object-storage/CDN origin only after separately choosing and
authorizing its cost and trust model.

The initial script supports --android-only if the larger Windows transport is pending.
The independently reviewed append-windows-candidate.py subsequently installs only the exact
Windows file, with its own newly generated signer. It preserves the existing Android route
and same expiry time, copies the prior root-only include to a root-only backup, verifies
both signed ranges and original site/stable behavior, and atomically rolls back only the
include if needed. It never replaces or extends a previously issued APK link. The append
script imports the initial installer by the staging filename install-update-channel.py;
copy install-candidate-channel.py to that name in the root-only stage. Do not archive
private receipts, signer-bearing backups or deployed includes in Git.

For external verification, run verify-private-links.py with the root-only transferred receipt
filename as the sole argument. It rejects HTTP redirects, checks unsigned 403, expired 410,
exact 64-byte Range 206, no-referrer/no-store, then streams the complete file into SHA-256
without installing a duplicate or exposing any URL in output.
The first deployment and Windows append readiness probes are bounded. Nginx reload is
asynchronous, so do not treat a brief old-worker 404 as success; wait only for exact new
responses and roll back if they never arrive. A failed append may safely reuse only its
already verified nonpublic file if no Windows location is active.
