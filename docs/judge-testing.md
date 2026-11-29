# Try Trade Shortcuts

[**Try the browser demo**](https://tradeshortcuts.xyz/sandbox/#liquidation) if you want to start immediately. Select **Liquidation alert → ▶ Play**, then use **Down → Click** to confirm **Close 50%**. The lens shows the paper fill. **Start over** resets the account.

## Hosted phone page

Open the [Trade Shortcuts phone app](https://tradeshortcuts.xyz/phone/). It connects to the public fake-only paper server without a token. No Bybit account, keys, or funds are needed.

## Local QR on your own G2

You need a phone paired with your G2, a computer with [Node.js 22.18+](https://nodejs.org/) and Git, and a trusted private Wi-Fi network shared by the phone and computer. Sign in to [Even Hub](https://hub.evenrealities.com/login) with the same account as on your phone, then fully quit and reopen the Even Realities app to enable its developer section. [Even Realities setup guide](https://hub.evenrealities.com/docs/get-started/quickstart)

**1. Run this in a terminal**

```sh
git clone https://github.com/AstralEX1/trade-shortcuts.git && cd trade-shortcuts && npm run demo -- --qr
```

Already cloned? Run `npm run demo -- --qr` in your checkout. The command installs dependencies on the first run and prints a QR code. The demo starts with a fresh paper account and needs no Bybit account, keys, or token entry.

**2. Scan and try a paper trade**

In the **Even Realities** app, open **Even Hub → Developer section → Scan QR** and scan the terminal QR. Keep the Even app and terminal open. When the **BTC long** liquidation alert appears, swipe down from **Dismiss** to **Close 50%**, then tap. The lens should show **Closed 0.025 BTC** in the same frame, then return automatically without another tap. The fill should appear in **History** on the phone.

The alert first appears about 30 seconds after the demo starts and can reopen while the condition holds. Press **Ctrl+C** to stop. Run `npm run demo -- --qr` again for a fresh account.

If the phone can't open the QR, check the two devices are on the same private Wi-Fi and allow the Even app local network access if prompted. With multiple network connections, run `npm run demo -- --qr YOUR_WIFI_IP` using the computer's Wi-Fi IPv4 address. This developer preview is open to devices that can reach the demo on your network while the command runs. [Even Hub local testing](https://hub.evenrealities.com/docs/test/local-testing)

## In the official Even Hub Simulator

On a computer with a desktop session, use the same clone command but omit `-- --qr`:

```sh
git clone https://github.com/AstralEX1/trade-shortcuts.git && cd trade-shortcuts && npm run demo
```

If you already cloned it, just run `npm run demo`. In the simulator use **Down → Click** on the BTC alert and check the fill in **Glasses Display** and in **History** in the simulator's **Browser** window. [Even Hub Simulator](https://hub.evenrealities.com/docs/test/simulator)

## Even Hub Beta

With an invitation, accept it on the Even account signed in on your phone, then install **Trade Shortcuts** from **Me → Beta tester** and open it from the G2 menu. The maintainer can confirm the build is in the **Beta** channel and your membership is **Active**. [Even Hub Beta testing](https://hub.evenrealities.com/docs/test/beta-testing)

In **Settings → Connection → Server**, leave the default public paper server **Address** and **Token** unchanged and blank, then tap **Connect**. Check for **Connected**, **Paper** or **Demo data** under **Account**, and **Live trading: Off** before testing. Turn **Answer alerts by voice** off for a gesture-only test. To use a private testnet server instead, enter its separate address and `APP_TOKEN`.

To verify the installed app can receive and answer a card, open **Settings → Even G2 → Send test to G2** and tap **OK** on **Connection check** on the lens. The phone should show **Confirmed on G2.** For a shortcut rehearsal, open the near-liquidation **Close position** shortcut, tap its title → **Test alert**, then select **Close 50%** on the G2. The result should say **Test only · nothing was sent** on the lens and in **History**.

## Hybrid Lite Testnet rehearsal (private pilot)

Use the separately prepared **Shortcuts Hybrid** package with its approved HTTPS relay. The paper QR and the published legacy Beta above use different servers. Personal testers enter a disposable Testnet API key and secret on the phone. Try Demo guests select **Try Demo** and need no exchange credentials. Installed iOS/Android, physical G2/R1 and authenticated Hybrid exchange execution have not been qualified.

**Operator preparation.** Use the dedicated shared account in the Bybit Testnet UI. Finish the preceding guest's run and check that the last order is resolved before preparing another position. A partial fill with a live remainder or an unknown order blocks the next run. If a submission may have reached Bybit, check its order reference and wait for reconciliation. Do not retry that close or bypass the journal by switching databases.

Prepare one one-way BTCUSDT position on the approved UTA 2.0 cross-margin account. The full quantity must be at most 0.01 BTC and meet the instrument's quantity step, minimum quantity and minimum notional. Allow at least 60 seconds from the previous submission. Start a fresh guest for the next judge and check that their History has no receipts from the previous guest. The account is shared, so schedule the runs one at a time. Trade Shortcuts never opens or resets a position during preparation.

**Judge flow.** On the phone, select **Try Demo**, check the position size, then tap **Review close on G2**. The card starts on **Dismiss**. Swipe to the close action and tap only after checking the side and quantity. Compare the outcome, filled quantity and order reference in phone History and Bybit Testnet. Find the reference under **Order details**. Acknowledged means the exchange received the request. If the result is unknown, leave the position alone and ask the operator to reconcile it.

If the account is flat, read-only or outside the supported size, ask the operator to prepare the account. Use the browser paper walkthrough above if a prepared Testnet position or paired glasses are unavailable.

### Run the Hybrid pilot locally

Use Node.js 22.18+ and run the following in separate terminals:

```sh
npm ci
npm run hybrid:server
```

```sh
npm run dev -- --mode personal --host 127.0.0.1
```

Use the local phone page to connect a disposable Bybit Testnet key pair. The Personal secret stays in phone memory; a cold launch may require entering it again. Monitoring pauses without fresh signed account data. Personal exposes the full existing 13-condition, 10-action, 12-template engine for USDT linear derivatives in supported UTA 2.0 cross/isolated accounts. The fixture suite exercises each condition and action through the signed HTTP transport. Hybrid voice confirmation uses the existing server-side OpenAI transcription when `HYBRID_VOICE_ENABLED=1` and the existing `OPENAI_API_KEY` are configured. A spoken yes starts a cancellable five-second countdown; gestures, a spoken no, losing focus or a failed cancellation check stop it. Use gestures if voice is unavailable. Never expose the key to the phone or logs. Verify real microphone capture and cancellation on the installed devices before relying on it. Actual exchange behavior and installed-device behavior still require independent qualification. The bounded BTCUSDT close limit applies to Try Demo, not Personal. Never enter Mainnet credentials.

For an approved installed trial, the maintainer must first provide a reachable HTTPS relay and the exact private package:

```sh
npm run pack -- --hybrid https://your-approved-relay.example /tmp/trade-shortcuts-hybrid.ehpk
```

The URL is a placeholder; this command alone does not establish a real exchange connection.

Use a dedicated Testnet UID for the shared Demo account and never connect that UID in Personal mode. The first successful binding pins an account to its mode in the durable journal; cross-mode binding is refused even after logout or restart. On an existing installation, reconcile earlier executions and verify account separation before upgrading. The relay is a single private Node process on loopback port 8789 by default. The operator provides the dedicated Testnet Demo credentials and fixed egress IP via protected server environment variables. Keep the SQLite journal and owner databases under `server/data/hybrid-v2/` restricted and backed up together. Do not reuse the public paper API or journal. Terminate TLS at the approved relay; exclude credentials and signatures from logs. Start with `HYBRID_DEMO_TRADING=paused HYBRID_PERSONAL_TRADING=paused` when qualifying the relay. Both flags accept `enabled` or `paused`. On Unix, `SIGUSR2` pauses both trading modes without interrupting read/reconciliation; a deliberate restart with the flags set to `enabled` is required to re-enable writes. A request already transmitted may still execute. Never start a second writer for the same account. Resolve uncertain orders before restoring or rolling back a journal.

## Verify the software

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run build:site
npm run pack -- --hybrid https://relay.example.invalid /tmp/trade-shortcuts-hybrid.ehpk
```

These checks and synthetic fixtures are not proof of installed-device behavior or live Testnet execution.
