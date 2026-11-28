# Personal Testnet signing PoC

The Phase 1 build connects one configured Bybit Testnet UID, reads its one-way BTCUSDT position and offers a full reduce-only market close of up to 0.01 BTC. The account must use UTA 2.0 cross margin. The order uses a 0.50% Bybit slippage tolerance relative to the exchange's best quote at submission. The quantity and side shown on the glasses are fixed. The fill price and fees remain exchange-determined.

The phone imports its key with non-extractable, sign-only Web Crypto. It signs only the built-in read operations and the selected G2/R1 card's exact close. The relay verifies the key's UID and permission profile before reading account or position data. It binds the review to the account, slot, side, quantity, exchange sequence and expiry, and obtains fresh account mode, position and instrument limits after the tap. A lost foreground event clears the local review. The host exit dialog keeps the signer inactive until the app returns. The relay accepts the write only against the reserved execution and fresh snapshot. It journals the intent before submission and checks all deadlines again when the TLS connection is ready. It sends each close at most once. Realtime and history reads match the stable `orderLinkId` and preserve cumulative fills, including a partial fill followed by cancellation.

## Local verification

Run from the repository root with Node.js 22.18 or later.

```sh
node --test app/test/personal-*.test.ts server/test/personal.test.ts
node scripts/personal-sim.ts
npm run typecheck && npm test && npm run build && npm run build:site
```

The simulator command opens two desktop windows and uses a loopback-only Vite fixture, SQLite and an in-process fake exchange. It proves Dismiss with zero orders, one submission after duplicate input, an interrupted submit response and a verified History fill from order evidence. Vite reports an expected socket hang-up for the interrupted reply. Keep the simulator WebView visible and in the foreground throughout the run. The fixture injects synthetic credentials into the local form and should only be run on the loopback interface. A separate regular-browser check can open the Personal build or `npm run dev -- --mode personal --host 127.0.0.1` and verify the safe Web Crypto diagnostic without entering any keys.

## Local evidence · 28 November 2026

- Focused Personal tests cover HMAC encoding, dismissal, duplicate confirmation, foreground loss, size/slot/side/epoch changes, invalid relay envelopes, permission screening, expired reviews, exit-dialog fencing, session expiry recovery and partial finality.
- Desktop browser reported secure context, matching HMAC and refused key export.
- Even Hub simulator with the fake adapter recorded zero writes on Dismiss and one write after duplicate taps and a lost response. The phone showed the unknown outcome and then the verified fill from fixture order history. Keep the simulator visible because a hidden WebView invalidates its review.
- Typecheck, the full test suite, app build, site build and both EHPK pack commands ran locally. The relay package was packed against a placeholder HTTPS origin to validate the build. Device measurements and real Testnet order evidence are pending.

## Installed build preparation

Use a private HTTPS relay with a single Node process, an IPv4 Bybit Testnet egress path and protected SQLite files. Provisioning and installation require a separate pilot approval. Keep a dedicated pilot database at `server/data/personal-poc.db` and use `PERSONAL_TESTNET_UID` for the approved account. The relay binds to loopback and reads no Bybit secret. Proxy only `/api/v1/personal/` and keep request bodies, query strings and authorization headers out of logs and tracing. Set an inbound connection limit at the proxy. Avoid forwarding the legacy API from this origin.

```sh
PERSONAL_TESTNET_UID=12345 npm run personal:server
npm run pack -- --personal https://your-private-relay.example /tmp/trade-shortcuts-personal.ehpk
npm run pack -- --personal-direct-diagnostic /tmp/trade-shortcuts-testnet-probe.ehpk
shasum -a 256 /tmp/trade-shortcuts-personal.ehpk /tmp/trade-shortcuts-testnet-probe.ehpk
```

Use the private relay's fixed outbound IP when creating the disposable HMAC key. Configure read/write with Contract Order and Position permissions only. The pilot refuses additional grants, RSA/FIX keys and other account modes. It accepts one connected installation for two hours. The phone holds its signer and bearer in memory. A second installation can connect after the first disconnects or expires. Each new session starts with empty History. Keep the original session open until the exchange outcome arrives.

If the original session expires while an order is unresolved, connect again with the pilot account. Use **Recover a previous close** and enter its exact order reference from Bybit Testnet or the pilot operator. Recovery reads Bybit and reports whether the earlier execution is now terminal. It preserves separation between each session's History. An unresolved journal entry fences new closes across owners and relay restarts. A missing order lookup leaves the fence in place.

If the WebView was lost before the tester saved the reference, the operator can look it up on the relay host. This read-only command prints only unresolved order references from the dedicated pilot database. Share those references privately with the verified pilot tester.

```sh
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite"
  const db = new DatabaseSync(process.argv[1], { readOnly: true })
  const rows = db.prepare(`SELECT json_extract(json, ?) AS ref
    FROM executions WHERE status IN (?, ?, ?, ?)
    AND coalesce(json_extract(json, ?), 0) = 0 ORDER BY created_at`)
    .all("$.terms.orderLinkId", "SUBMITTING", "ACKNOWLEDGED", "UNKNOWN", "PARTIALLY_FILLED", "$.terminal")
  for (const { ref } of rows) console.log(ref)
  db.close()
' server/data/personal-poc.db
```

The Personal package allows only the supplied relay origin. The separate diagnostic package allows the Bybit Testnet origin and exposes a signed key-info GET. Use it to test direct REST reachability and CORS without an order. Use the relay build for the trade trial.

## Physical checklist for iOS and Android

Run the following separately on each platform. Record the EHPK SHA-256, OS, Even host, SDK and G2/R1 firmware versions, date, secure-context result, origin class and bridge status. Use only disposable Testnet keys and positions. Enter real credentials locally and disable raw traffic recording. Use a synthetic canary when inspecting serialized field names before encryption.

| Check | Evidence |
| --- | --- |
| Open both private packages before entering any key. Compare the built-in HMAC and export refusal results. Run the read-only Testnet probe, including a disposable invalid key check for a readable error. | Record preflight and signed read success or the observed failure class, clock offset and timing. A failed Web Crypto probe blocks credential entry. |
| Pair G2 and R1. Connect the Testnet account, verify its hint and position, and request a close. Tap Dismiss on the glasses. Request a fresh review. | Compare account hint, position side, quantity, slot and tolerance on G2. Check the Testnet order screen for zero orders from Dismiss. |
| Confirm one separately prepared close on each platform with a deliberate G2 or R1 tap. Cover both input surfaces across the trial. Repeat the tap on the same card. | Record one distinct order reference per platform, Testnet order status, actual cumulative fill and average price if filled, and matching phone History. Track acknowledgement separately from the fill. |
| Repeat with synthetic fixtures after switching apps, locking the screen, losing the G2 connection, changing the position and interrupting the reply. | A stale or abandoned review produces zero writes. A lost reply gives one original execution and can settle from exchange evidence when the network returns. If the session expires, recover with the exact reference from the same Bybit account and verify the new History remains empty. |
| Record timings for connect, review, tap to acknowledgement, and tap to verified result. | Record sample counts and p50/p95/p99 separately by OS. Record any censored attempts and whether the 3 s Bybit window or the post-tap freshness limit expired. |

The installed-device gate requires an exchange-backed result on both platforms. The simulator uses a fake exchange and does not establish hardware input, installed network permissions, physical foreground transitions, or real Bybit fills. The implementation does not use voice, persistent credentials, Try Demo or Mainnet in this pilot.

References: [Bybit signing](https://bybit-exchange.github.io/docs/v5/guide), [key permissions](https://bybit-exchange.github.io/docs/v5/user/apikey-info), [position identity](https://bybit-exchange.github.io/docs/v5/position), [order creation](https://bybit-exchange.github.io/docs/v5/order/create-order), [order readback](https://bybit-exchange.github.io/docs/v5/order/open-order).
