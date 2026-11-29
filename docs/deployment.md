# Hosted Bybit Testnet relay

The only supported exchange architecture for the hackathon release is Hybrid. Paper tools remain isolated developer/demo fixtures. Do not point the Hybrid package at the legacy paper or Testnet API.

**Operator preparation.** Use the dedicated shared account in the Bybit Testnet UI. Finish the preceding guest's run and check that the last order is resolved before preparing another position. A partial fill with a live remainder or an unknown order blocks the next run. If a submission may have reached Bybit, check its order reference and wait for reconciliation. Do not retry that close or bypass the journal by switching databases.

Prepare one one-way BTCUSDT position on the approved UTA 2.0 cross-margin account. Optionally prepare small additional USDT linear positions (for example ETHUSDT or SOLUSDT) on the same dedicated Testnet account to demonstrate the multi-position list; those rows are display-only in Try Demo. The full quantity must be at most 0.01 BTC and meet the instrument's quantity step, minimum quantity and minimum notional. Allow at least 60 seconds from the previous submission. Start a fresh guest for the next judge and check that their History has no receipts from the previous guest. The account is shared, so schedule the runs one at a time. Trade Shortcuts never opens or resets a position during preparation.

## Run Hybrid locally

Use Node.js 22.18+ and run the following in separate terminals:

```sh
npm ci
npm run hybrid:server
```

```sh
npm run dev -- --mode personal --host 127.0.0.1
```

Use the local phone page to connect a disposable Bybit Testnet key pair. The Personal secret stays in phone memory; a cold launch may require entering it again. Monitoring pauses without fresh signed account data. Personal exposes the full existing 13-condition, 10-action, 12-template engine for USDT linear derivatives in supported UTA 2.0 cross/isolated accounts. The fixture suite exercises each condition and action through the signed HTTP transport. Hybrid voice confirmation uses the existing server-side OpenAI transcription when the relay has `OPENAI_API_KEY` configured and `HYBRID_VOICE_ENABLED` is not `0`. A spoken yes starts a cancellable five-second countdown; gestures, a spoken no, losing focus or a failed cancellation check stop it. Use gestures if voice is unavailable. Never expose the key to the phone or logs. Verify real microphone capture and cancellation on the installed devices before relying on it. Actual exchange behavior and installed-device behavior still require independent qualification. The bounded BTCUSDT close limit applies to Try Demo, not Personal. Never enter Mainnet credentials.

The hosted HTTPS relay is `https://hybrid.31-77-204-20.sslip.io`. Build the exact private package for an installed trial:

```sh
npm run pack -- --hybrid /tmp/trade-shortcuts-hybrid.ehpk
```

The package embeds the hosted relay by default. This command alone does not establish a real exchange connection.

Use a dedicated Testnet UID for the shared Demo account and never connect that UID in Personal mode. The first successful binding pins an account to its mode in the durable journal; cross-mode binding is refused even after logout or restart. On an existing installation, reconcile earlier executions and verify account separation before upgrading. The relay is a single private Node process on loopback port 8789 by default. The operator provides the dedicated Testnet Demo credentials and fixed egress IP via protected server environment variables. Keep the SQLite journal and owner databases under `server/data/hybrid-v2/` restricted and backed up together. Do not reuse the public paper API or journal. Terminate TLS at the approved relay; exclude credentials and signatures from logs. Start with `HYBRID_DEMO_TRADING=paused HYBRID_PERSONAL_TRADING=paused` when qualifying the relay. Both flags accept `enabled` or `paused`. On Unix, `SIGUSR2` pauses both trading modes without interrupting read/reconciliation; a deliberate restart with the flags set to `enabled` is required to re-enable writes. A request already transmitted may still execute. Never start a second writer for the same account. Resolve uncertain orders before restoring or rolling back a journal.

## Release gate

Build `npm run pack -- --hybrid /tmp/trade-shortcuts-hybrid.ehpk` and publish the resulting package to the Even Hub Beta channel. The operator must verify the real origin, package ID/version, active tester membership, voice capability and authenticated Testnet execution before declaring the hosted flow ready. The source build does not deploy a relay or publish Beta. Keep the shared account dedicated to the demo, enable writes explicitly only after qualification, and run guests serially. Never use Mainnet credentials.

## Diagnose a shared account read failure

On the relay host, from the checkout, run `npm run check:demo` with the same protected environment as the running Hybrid service (the command also reads a local .env when present). It performs the same signed read and account validation as Try Demo, without placing orders, changing trading flags, or printing keys, account IDs or positions. A successful result confirms read access only; enable trading separately after qualification. If the service and command use different environment variables, the result does not diagnose the running service.
