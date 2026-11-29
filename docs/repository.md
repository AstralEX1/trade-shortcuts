# Repository guide

## Quick checkout for reviewers

```sh
git clone --depth 1 https://github.com/AstralEX1/trade-shortcuts.git
cd trade-shortcuts
```

See [judge testing](judge-testing.md) for browser, simulator and G2 instructions. A shallow checkout avoids downloading the historical Git objects; a full clone is still available for development.

## Layout

| Directory | Purpose |
| --- | --- |
| `app/` | Phone and G2 application, packaging and application tests |
| `server/` | Backend, exchange integration, rule engine and backend tests |
| `shared/` | Shared contracts and types |
| `site/landing/` | Public website, including its served static assets and bundled JavaScript |
| `site/sandbox/` | Browser simulator source and tests |
| `scripts/` | Development, demonstration and verification scripts |
| `docs/` | Reviewer and developer documentation |
| `.github/workflows/` | Automated checks |

## Archived submission media

The following promotional originals are available at immutable GitHub commit links, rather than in the current checkout. They are not required to run the app or build the site.

- [dorahacks-alerts-collage.png](https://github.com/AstralEX1/trade-shortcuts/blob/5bf853d1e3bd6fc4de87b0305bc7def66e5d8cfe/assets/dorahacks-alerts-collage.png)
- [dorahacks-collage.png](https://github.com/AstralEX1/trade-shortcuts/blob/5bf853d1e3bd6fc4de87b0305bc7def66e5d8cfe/assets/dorahacks-collage.png)
- [lens-detail.jpg](https://github.com/AstralEX1/trade-shortcuts/blob/5bf853d1e3bd6fc4de87b0305bc7def66e5d8cfe/assets/lens-detail.jpg)

- [phone-shortcuts.png](https://github.com/AstralEX1/trade-shortcuts/blob/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/phone-shortcuts.png)
- [phone-editor.png](https://github.com/AstralEX1/trade-shortcuts/blob/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/phone-editor.png)
- [phone-history.png](https://github.com/AstralEX1/trade-shortcuts/blob/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/phone-history.png)
- [lens-alert.jpg](https://github.com/AstralEX1/trade-shortcuts/blob/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/lens-alert.jpg)
- [lens-fill.jpg](https://github.com/AstralEX1/trade-shortcuts/blob/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/lens-fill.jpg)
- [hybrid-lite.svg](https://github.com/AstralEX1/trade-shortcuts/blob/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/hybrid-lite.svg)
- [demo.mp4](https://github.com/AstralEX1/trade-shortcuts/blob/43f385f549d7c32e133f1b363bc7e22db40c5472/assets/demo.mp4)

README images use immutable raw URLs; the paper demo clip uses an immutable GitHub file URL. Even Hub listing cover and icons remain in the current checkout because the external publishing workflow has not been verified.

Keep the website's own `site/landing/img/` and `site/landing/js/islands.js` until the production deployment's build and asset delivery have been verified. Keep the browser simulator, packaging inputs, tests and dependency lockfiles. Do not commit generated app packages, local databases, secrets or screenshots from development runs.
