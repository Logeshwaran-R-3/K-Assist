# Recent sales backend sync + foreground notifications

Date: 2026-12-20 · Status: **COMPLETE** (device-verified on Xiaomi `89714201982b`)

## 1. Sell → Recent → Undo (backend-backed)

Root cause: demo commits mirrored movements locally via `addMovement`, but
`liveCommit` posted sales to the server without ever recording them locally —
Recent kept showing seed-era rows, and Undo targeted seed ids that the backend
correctly rejected as `NOT_FOUND`. Sales were stored server-side all along;
they were just invisible and un-undoable in the UI.

Fix (`apps/mobile/public/app.js`):

- `mirrorLiveMovement` — every server-confirmed movement (sale, OCR confirm,
  stock add, reversal, redo, proposal opening) is prepended to Recent with its
  real server id/balance and the variant qty follows the server balance.
- `refreshMovementsLive` — Home hydrates Recent from
  `GET /inventory/latest?shopId=&limit=30` (already existed server-side), so
  movements from any device/session/staff appear with Undo/Redo chains intact.
- Undo/Redo now operate on server ids: Undo posts `/inventory/reverse`,
  Redo posts a compensating movement; both mirror locally.

Device evidence (retailer, live): Sell AppDrive Sugar 1 kg ×1 → banner
"Sale done… See Recent sales on Home"; Recent head = server movement
`56092f75…` Sale −1; Undo → "Undone. Stock fixed.", reversal `e692c06b…`
(+1, reverses `56092f75`) mirrored; independent API read-back shows the same
pair at the head of `GET /inventory/latest` with balance restored to 0.

## 2. Notifications while the app is open

Root cause: the inbox only refreshed when the bell was tapped, and Capacitor
does not display FCM pushes received in the foreground.

Fix:

- `apps/mobile/public/app.js`: inbox polling every 30s while visible (plus on
  `visibilitychange` return and native resume), fresh-row detection with a
  toast (`#notif-toast`, tap opens the inbox) and badge update; the toast is
  decoupled from badge rendering so a chrome fault can't suppress it.
- `apps/mobile/public/native-bridge.js`: foreground pushes
  (`pushNotificationReceived` / action performed) are forwarded as
  `kassist:push-received`; the app inserts them into the inbox and toasts.
- `apps/mobile/public/api.js`: all API fetches now use `cache: 'no-store'`
  (live reads were at risk of stale heuristic caching) and a 20s abort timeout
  so a stalled cellular fetch fails into the retry path instead of hanging
  the poller indefinitely (observed live: fetches to API Gateway intermittently
  stall for tens of seconds on cellular; the next 30s tick recovers).

Device evidence: with the retailer app open in the foreground, an API-side
payment record + supplier acknowledgement + dispatch created
"Payment acknowledged — ₹1.00 acknowledged"; the open app toasted exactly that
text and the badge moved 20 → 21 without any tap or restart (screenshot
`apps/mobile/.android-tmp/inbox-ack.png`). Delivery latency on cellular was
1–2 poll ticks while fetches stalled; on Wi-Fi it is one tick.

## 3. Push-token registration (server)

- `POST /devices/push-tokens` (`services/api/src/index.mjs`): authenticated,
  idempotency-keyed registration storing token+platform per user/shop
  (`repos.pushTokens`, token-keyed upsert in memory and Aurora).
- Migration `0004_push_tokens` (`db/migrations/0004_push_tokens.*.sql`, runner
  list + check-migrations updated to 51 tables) applied to dev Aurora via
  `scripts/migrate-data-api.mjs`. Note: Batch 2 had applied 0001–0003 without
  recording version rows; the runner therefore tried to replay 0001 and failed
  on existing tables. Version rows for 0001–0003 were recorded (schema already
  matched), after which the runner applied only 0004 (3 statements).
- `KassistCompute-dev` redeployed; live check: register → 201
  `{registered:true,…}`, missing token → 400 VALIDATION.
- Actual FCM delivery still needs operator inputs that were not fabricated:
  `google-services.json` in the Android app and an SNS platform application
  ARN (`pushPlatformApplicationArn` context). The dispatcher Lambda already
  supports endpoint registration/publish once those exist.

## Tests

Written red-first, then green: push-tokens HTTP (notify.test), shop-wide
`/inventory/latest` HTTP (inventory.test), Aurora push-token roundtrip
(aurora-repositories.test, fake now loads 0004), app wiring pins
(live-wiring.test: mirror/hydration/polling/toast/native forwarder).
Full root suite: **169 pass, 0 fail**; check-migrations OK (51 tables).

## Artifacts / changed files

- `apps/mobile/public/app.js`, `api.js`, `native-bridge.js`, `index.html`
- `services/api/src/index.mjs`, `repositories.mjs`
- `db/migrations/0004_push_tokens.up.sql`, `0004_push_tokens.down.sql`
- `scripts/migrate-data-api.mjs`, `scripts/check-migrations.mjs`
- tests in `services/api/test/{notify,inventory,aurora-repositories}.test.mjs`,
  `services/api/test/aurora-fake.mjs`, `apps/mobile/test/live-wiring.test.mjs`
- Debug APK `apps/mobile/dist/k-assist-debug.apk` SHA-256
  `376ab8f83c1f83c3ee8b38d232558c30387e625098746ec67f3698b7ac11b6d8`
  (built from the shared tree, which also contains the parallel
  product-name/language session's in-progress changes). No final production
  APK/AAB. All changes uncommitted.

## Residuals

- Fresh installs still seed demo movements; they are replaced by server rows
  on first successful hydration, and Undo on a purely-seed row (shop with zero
  server movements) still returns NOT_FOUND by design.
- The test dispatch drained 134 historical outbox entries, so inboxes now
  contain backfilled projections (mark-all-read exists in the inbox UI).
- System-tray push delivery remains operator-gated (google-services.json +
  SNS platform app); foreground in-app delivery works today via polling and,
  once FCM is configured, via the native foreground listener.
