# Trade Shortcuts

Trading alerts and order confirmations for [Even Realities G2](https://www.evenrealities.com/) smart glasses.

Set a shortcut on your phone. The glasses show what triggered it, and the exact order, before anything is sent.

**[Phone app](https://tradeshortcuts.xyz/phone/)** · **[Website demo](https://tradeshortcuts.xyz/sandbox/#liquidation)** · **[Watch the project pitch](https://x.com/AstralEX163/status/2126603447172841705)** · [Try on your G2](docs/judge-testing.md) · [Project site](https://tradeshortcuts.xyz/)

The hosted phone page uses a paper-only backend. The private Hybrid Testnet pilot is a separate build.

## Features

- Build shortcuts from templates, or combine conditions and actions in the phone editor.
- Check price, PnL and distance to liquidation for open positions.
- Get an alert for a market move or position risk. Review the quantity or price before confirming.
- See fills on the glasses. Filled, expired and skipped proposals stay in phone History.
- With voice on, say “no” to dismiss. “Yes” confirms after a five-second cancel window.

## Screenshots

<table>
  <tr>
    <th>Shortcuts on the phone</th>
    <th>Alert and fill on G2</th>
  </tr>
  <tr>
    <td align="center"><img src="assets/phone-shortcuts.png" width="226" alt="Phone shortcut tiles with action icons, titles and on/off switches"></td>
    <td align="center">
      <img src="assets/lens-alert.jpg" width="376" alt="G2 alert for a BTC long near liquidation, with Dismiss and Close 50% choices"><br>
      <img src="assets/lens-fill.jpg" width="376" alt="G2 result showing 0.025 BTC closed and the demo position reduced from 0.050 to 0.025 BTC">
    </td>
  </tr>
</table>

These are existing product and paper-simulator screens, not evidence of installed Hybrid hardware execution. Lens frames are from the Even Hub Simulator. [27-second clip](assets/demo.mp4) · [BTC position on the lens](assets/lens-detail.jpg)

<table>
  <tr>
    <th>Templates</th>
    <th>Rule editor</th>
    <th>History</th>
  </tr>
  <tr>
    <td align="center"><a href="site/landing/img/app/templates.jpg"><img src="site/landing/img/app/templates.jpg" width="190" alt="Phone templates grouped by Protect, Take profit and Market"></a></td>
    <td align="center"><a href="assets/phone-editor.png"><img src="assets/phone-editor.png" width="190" alt="Phone editor showing a liquidation condition and a close-position action"></a></td>
    <td align="center"><a href="assets/phone-history.png"><img src="assets/phone-history.png" width="190" alt="Phone History showing filled, expired and skipped proposals"></a></td>
  </tr>
</table>

## Website demo

1. Open the [demo](https://tradeshortcuts.xyz/sandbox/#liquidation) and press **Play** under the glasses, or drag the BTC chart down.
2. When the alert appears, press **Down** to select **Close 50%**, then **Click**.
3. The lens shows **Closed 0.025 BTC**. **Start over** resets the demo.

Runs in the browser. No account and no install. The [local demo](#demo) also writes the fill into phone History.

## Architecture · Hybrid Lite

Trade Shortcuts is an **Even Hub Plugin**. The phone runs the plugin and interprets G2/R1 input. Trade Shortcuts Cloud watches the market and evaluates the trader’s rules. The official plugin requires explicit confirmation of a specific proposed trade. Personal signing stays on the phone; Demo uses our own Cloud-held Testnet key.

**Local Testnet pilot.** Connect one Personal Testnet key pair, configure a liquidation-distance shortcut and review a full reduce-only BTCUSDT close (up to 0.01 BTC) on G2. Other trading rules and actions are not yet qualified in Hybrid. Try Demo uses a shared Testnet account prepared by the operator. The browser demo uses paper positions. [Try Demo preparation](docs/judge-testing.md#hybrid-lite-testnet-rehearsal) covers one judge at a time. Physical G2/R1, installed iOS and Android, and authenticated exchange execution remain release checks. [Run the Hybrid pilot](docs/hybrid-lite-plan.md#run-the-hybrid-pilot-locally)

<img src="assets/hybrid-lite.svg" width="640" alt="Hybrid Lite: G2 and R1 connect to the Even Hub plugin; Personal signing stays on the phone; Cloud evaluates rules, relays signed requests and signs Demo requests; Bybit Testnet provides exchange data and execution.">

| Experience | What the trader does | Where the credential and data go |
| --- | --- | --- |
| **Connect Bybit Testnet** | Enter one Testnet API key and secret. Review a proposal on G2 and confirm or dismiss it. | The phone holds the secret. Cloud receives the key identifier, short-lived signatures and private account data. The phone checks the displayed terms before signing a write. |
| **Try Demo** | Join without credentials. Review and confirm a capped G2 close when the operator has prepared the shared position. | Cloud signs with our Testnet key. The pilot assumes one judge using our Testnet balance and positions. Each session has its own rules, proposals and History. |
| **Browser demo today** | Open the liquidation scenario and confirm a paper close. | The exchange and display are simulated in the browser. |

For testing today, use the [browser scenario](https://tradeshortcuts.xyz/sandbox/#liquidation) or the [published judge guide](https://github.com/AstralEX1/trade-shortcuts/blob/main/docs/judge-testing.md) for local QR, simulator and invitation-only Beta. The Beta channel determines the available build.

The Hybrid pilot embeds the Cloud address and establishes the session automatically. Personal monitoring pauses when the phone cannot sign fresh private reads. Public data can be fetched independently, but continuous private monitoring and G2 delivery are not guaranteed. Cold launches may require credential re-entry and start a new History. History distinguishes fills, partial fills and unresolved submissions. Try Demo uses Bybit **Testnet**, a separate environment from Bybit Demo Trading.

Mainnet stays blocked. A future **Hybrid Full** design can add a separate read-only credential for continuous private monitoring. Trading authority stays on the phone. [Architecture and trust boundaries](docs/hybrid-lite.md) · [Implementation plan and device checklist](docs/hybrid-lite-plan.md)

## Legacy and paper implementation

The phone and the glasses talk to one rule server. It polls prices and positions, then checks each shortcut.

[Legacy architecture diagram](assets/architecture.png)

The legacy adapter holds its exchange key on the server and supports Bybit Demo Trading and Testnet. The app holds no funds.

```
app/src/
  main.ts           Glasses bridge and phone boot
  api.ts            Rule server client
  view.ts           Lens screens
  phone/            Shortcut list, editor, history, settings

server/src/
  main.ts           API, polling, exchange choice
  http.ts           HTTP routes
  session.ts        Poll, evaluate, confirm
  engine.ts         Condition checks
  registry.ts       Shortcut catalog
  validate.ts       Rule checks
  proposals.ts      Exact order for one trigger
  execute.ts        Send a confirmed order
  bybit.ts          Bybit V5 Demo and Testnet
  fake-exchange.ts  Built-in demo exchange
  store.ts          SQLite alerts and history
  notify.ts         Deliver alerts to open clients
  stt.ts            Optional voice transcription

site/sandbox/src/
  page.ts           Website demo
  backend.ts        Same server, in the browser
  exchange.ts       Demo prices and positions
  lens.ts           Simulated G2 display
  scenarios.ts      Playable scenarios
```

A proposal opens on the glasses with **Dismiss** selected. The server checks it again before sending the order, ignores a repeated confirm, and stores the result in History.

## Controls

| Input | Positions | Alert |
| --- | --- | --- |
| Swipe | Move between positions | Select **Dismiss** or the proposed action |
| Tap | Open details. Tap again for a close proposal | Choose the selected option |
| Double tap | Back to the list | Dismiss the alert |

In the legacy private build, with voice on, choose **Speak** and say “close” or “закрой” for the position in focus. Opening a position that still needs a size or leverage is manual. [Glasses screens](docs/glasses-shortcuts.md) · [Interface notes](docs/design.md)

## Setup

[Node.js 22.18 or newer](https://nodejs.org/) and Git.

### Demo

```bash
git clone https://github.com/AstralEX1/trade-shortcuts.git && cd trade-shortcuts && npm run demo
```

Wait for the BTC **Near liquidation · half** alert, then confirm **Close 50%** the same way as the [website demo](#website-demo). The fill shows on the lens and in phone History.

Ctrl+C stops it. Run `npm run demo` again for a fresh demo.

### On a G2

Run `npm run demo -- --qr` from the checkout and scan the QR in the Even Realities app. The [testing guide](docs/judge-testing.md) covers Developer Mode, the paper trade walkthrough and Even Hub Beta. The [setup guide](docs/setup.md) covers a persistent server and an installable `.ehpk`.

### Checks

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run build:site
npm run pack -- --hybrid https://relay.example.invalid /tmp/trade-shortcuts-hybrid.ehpk
```

The placeholder Hybrid package is a build check, not a working exchange connection. Use the [release preflight](docs/hybrid-lite-plan.md#release-preflight) before an approved trial.

## Tech stack

- [@evenrealities/even_hub_sdk](https://www.npmjs.com/package/@evenrealities/even_hub_sdk)
- [@evenrealities/evenhub-simulator](https://www.npmjs.com/package/@evenrealities/evenhub-simulator)
- [TypeScript](https://www.typescriptlang.org/) + [Vite](https://vitejs.dev/)
- [Node.js](https://nodejs.org/)
- [OpenAI](https://platform.openai.com/docs/guides/speech-to-text)
- [React](https://react.dev/) + [Base UI](https://base-ui.com/)

## Heads Up Hackathon

Built for the Exchanges & Stocks track. [Submission brief](docs/dorahacks.md)

| Where | What was checked |
| --- | --- |
| Website demo and Even Hub Simulator | BTC alert, confirm, fill, and History |
| Bybit Testnet (legacy server signer) | Open, reduce-only close, stop, take-profit, and a limit cancel on XRPUSDT; not proof of the Hybrid signing path |
| Hybrid local integration | Synthetic exchange and simulator rehearsals; authenticated installed-plugin execution pending |
| Physical G2 and R1 | Not checked on a device yet |

[Test notes](docs/handoff.md)

### API requests

- **Even Hub SDK** should report when a page has rendered, so updates are not paced with fixed delays.
- **Bybit V5** should return the ROI shown in the Bybit app, including after an isolated-margin change.
- **Bybit V5** should accept a client request id for an isolated-margin change, and a way to look up the result.

## License

[MIT](LICENSE) · [Privacy policy](https://tradeshortcuts.xyz/privacy.html) · [Even Hub listing](docs/store-listing.md)
