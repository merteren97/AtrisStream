# webOS 0.2.23 preview

The base is a2e75a2. The change since v0.2.22 (d3a7b26) was iOS-only.
This preview covers TV only. Sunny SN32QHMLN-W02 firmware and LG 22/23
hardware behavior remain unverified.

## Reproduce

Use Node 22 on Linux in webos/. Run npm ci, npm run package:ipk,
python3 scripts/verify-ipk.py and npm run test:service. Set WEBOS_SERVICE_NODE
to an absolute Node 12.22.12 executable for the child process in
node --test service-tests/service.test.mjs. Run python3 service-tests/navigation.py
with Python Playwright and Chrome or Chromium on PATH. Only the explicit
--dev-port command starts the local HTTP RPC listener.

The build takes webOSTV.js 1.2.13 from LG Electronics' pinned @webos-tools/cli
3.2.6 TV template (bootplate-web). Vite checks the SHA-256 before packaging.
The package check verifies the same bytes and the tested service bundle.
See the [LG CLI](https://www.npmjs.com/package/@webos-tools/cli) and its included
license notices. The CLI TV serviceinfo template omits commands. Keep the
private service declaration and verify runtime methods against the dispatcher.
The platform supplies webos-service. The [LG activity lifecycle](https://webostv.developer.lge.com/develop/guides/js-service-faq)
is used while the player or LAN pairing view is active, with a 45-second expiry.

## In-place acceptance

1. Record model and firmware. Compare the downloaded IPK with SHA256SUMS.txt.
   Install over the existing app, without deleting its data or modifying permissions.
2. Cold start and check Settings for Luna, service version and last repository sync.
   BRIDGE_UNAVAILABLE indicates the JS/native bridge. LUNA_TIMEOUT indicates no
   timely reply. STORAGE_UNAVAILABLE indicates a local state issue. REPO codes
   concern the remote index or its artifacts. Share only sanitized status text.
3. Refresh the official v2 index. Install a trusted test plugin. Disconnect Wi-Fi,
   refresh, check cached entries, reconnect and retry. Confirm preferences,
   progress, installed sources and watchlist survive exit, standby and restart.
4. In Sources → LAN Sync use arrows to select IP, OK to edit, OK to advance.
   Repeat for port and PIN. Back closes editing. OK on Pair submits. Test sync
   with an authorized peer. Do not share screenshots containing PINs or tokens.
5. Play authorized HLS for ten minutes with subtitles. Seek, pause, resume, put
   the TV in standby, return and exit. Verify proxy recovery and service shutdown.

Do not promote before the physical checks. If the preview fails, retain state
and install a corrected higher build over it. Only use a previous signed package
if the TV permits an in-place downgrade. Never uninstall to force a rollback.

## Revision 2

Use AtrisStream-webOS-v0.2.23-r2.ipk and its own .sha256 file. The initial
release tag and IPK remain in place. Settings shows r2 and /api/v1/info
reports revision r2 after the update. If the installer refuses the same
version, keep the installed data and report the installer response.

On a network where GitHub Raw resets, refresh the official index and install
a trusted plugin. Only the official repository paths use GitHub Contents
with the raw media type. Verify that Sources shows the canonical URL once.
Try pairing in both directions while the LAN page is open. Check progress
sync and repeat after standby. Keep the PIN and token private.

## Revision 3 performance checks

Use AtrisStream-webOS-v0.2.23-r3.ipk. Confirm the revision in the service
status, since the package version remains 0.2.23. Recheck R2 pairing and
official repository downloads before promoting the preview.

1. Open Home, browse several rows with the remote, visit Movies and go back.
   Check that all rows remain reachable. Repeat with a different source.
2. Compare a first visit with a repeat visit under Settings → Performance.
   Refresh the measurements and check cache hits. Clear the catalog cache
   and confirm a new Home visit fetches again. History should remain intact.
3. Try an all-source search while a provider is slow. Check that the UI
   and service status still respond. The first plugin call starts a worker
   and can take longer than subsequent calls.
4. Start a subtitled title, pause and resume, exit, reopen the app and
   check the resume position. Verify completion and removal from history.

The Chromium fixture has 10 rows of 20 cards. It checks request counts and
layout reads, not hardware frame rate. The Node fixture holds a plugin HTTP
response until the service answers a separate ping. Neither fixture measures
Sunny hardware latency. Session measurements stay in memory.
