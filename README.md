# Verdanze

[![CI](https://github.com/FarelRA/verdanze/actions/workflows/ci.yml/badge.svg)](https://github.com/FarelRA/verdanze/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22.15-blue)](https://nodejs.org/)

An [MCP](https://modelcontextprotocol.io/) server that lets your AI agent explore Tokopedia through your own signed-in browser. Search products and shops, read prices, variants, reviews and flash sales, compare listings, and inspect your own orders, cart, vouchers and coins. On request it can also add to cart, adjust quantities, like a product, follow a shop, claim a shop voucher, and price a checkout without ordering anything.

## Features

- **Structured output on every tool.** Every tool returns typed fields under `structuredContent` alongside human readable text, so agents can chain calls without scraping prose.
- **Discovery:** keyword and shop search, categories and category browsing, recommendations, search suggestions, and the current flash sale.
- **Product detail:** price and price range, discount, shop voucher price, rating and sold counts, stock, specs, shipping, seller info, per variant prices and model IDs, exact per variant stock counts on request, buyer reviews with media, and side by side comparison of 2 to 5 products.
- **Your account (read only):** login status, orders and order detail, saved vouchers, Tokopedia coins, notifications, cart contents, and a shop's claimable vouchers.
- **Actions on request:** add to cart through the product page buy box, change cart quantities or remove a line, like or unlike a product, follow or unfollow a shop, claim a shop voucher into your wallet.
- **Checkout preview:** ticks the lines you choose, opens Tokopedia's checkout page, and reports the real total (merchandise, per shop shipping with courier and delivery days, service fee, vouchers, coins, payment total). It never clicks anything on the checkout page, never orders or pays, and puts your cart ticks back as they were.
- **One shared browser:** a single background daemon owns the browser and your saved session. Every MCP client attaches to the same daemon, and it closes itself when the last client disconnects.
- **Self healing:** if the daemon dies, the next call starts a fresh one. A call interrupted mid-flight is reported as an error and never replayed automatically, so an action is never applied twice by accident.

## Background

Tokopedia only serves its product, cart and account data to requests that its own app makes from a real browser, with per request signatures that cannot be minted outside that app. Copying those requests by hand is fragile and detectable. `verdanze` takes the other path: it drives [Camoucat](https://github.com/daijro/camoucat) (a fingerprint patched Firefox) with a persistent profile that you sign in to once, navigates to the real Tokopedia pages, and reads the responses Tokopedia's own app fires while the page works. Writes are never hand crafted either: the tools click Tokopedia's own buttons (+ Keranjang, the cart quantity steppers and trash, the heart, Follow, Claim) and wait for Tokopedia to confirm.

Differences from a plain HTTP scraper: prices and stock come from signed in pages, so they match what you see in your browser; the session is yours, stored locally; and nothing is sent anywhere except to Tokopedia. 

## Requirements

- [Node.js](https://nodejs.org/) 22.15 or newer.
- An MCP client (Claude Desktop, Cursor, opencode, or any client that speaks MCP over stdio).
- A Tokopedia account, to sign in once. The session is saved in a local browser profile (`~/.verdanze/firefox-profile` by default).
- On Linux servers, Xvfb (the browser runs on a virtual display). `verdanze doctor` checks for it.
- Internet access on first use: the Camoucat browser build downloads once (into the Camoucat cache) and is reused after that.

## Installation

Pick one way to install, then download the browser and sign in once.

### 1. Install the server

With `npx` (nothing to install globally):

```bash
npx -y @farelra/verdanze --version
```

Or as a global package:

```bash
npm install -g @farelra/verdanze
```

Or from source:

```bash
git clone https://github.com/FarelRA/verdanze.git
cd verdanze
npm ci
npm run build
```

### 2. Download the browser ahead of time (optional)

The browser downloads by itself on first use. To do it up front instead (recommended, so the first tool call cannot time out):

```bash
# from npx or a global install:
npx -y @farelra/verdanze install
# from a source checkout:
node build/cli.js install
```

### 3. Sign in to Tokopedia once

```bash
# from npx or a global install:
npx -y @farelra/verdanze login
# from a source checkout:
node build/cli.js login
```

A browser window opens on the Tokopedia sign in page. Sign in (and solve a captcha if Tokopedia asks), then close the window or press Enter in the terminal. The session is saved in the profile, and later calls reuse it. Sign in needs a visible window, so run this on a desktop session; on a headless server, sign in on another machine and copy the profile directory over.

If the client is already running, quit it first: the terminal sign in uses the same browser profile, and the daemon owns it while a client is connected. A visible window is also not needed for day to day use: the server browser runs on a virtual display with no window at all.

### 4. Check your setup

```bash
npx -y @farelra/verdanze doctor          # node, browser install, profile, Xvfb
npx -y @farelra/verdanze doctor --login  # also verify the saved sign in
```

## Usage

Add the server to your MCP client. With `npx`:

```json
{
  "mcpServers": {
    "verdanze": {
      "command": "npx",
      "args": ["-y", "@farelra/verdanze"]
    }
  }
}
```

From a source checkout:

```json
{
  "mcpServers": {
    "verdanze": {
      "command": "node",
      "args": ["/path/to/verdanze/build/cli.js"]
    }
  }
}
```

### Example prompts

Once the client is connected, ask your agent things like:

- "Search Tokopedia for a wireless mouse under Rp200.000 with at least 4.5 stars, and show me the cheapest three."
- "Compare these two products on price, rating, sold count and shipping." (pass their shop and item IDs, or links)
- "List every variant of this product with model IDs. Is the black one in stock, and how many are left?"
- "Read the reviews for this product and summarise what buyers complain about."
- "Show my cart. Add two more of the black variant, then remove the other line."
- "Price my selected cart items at checkout. Do not order anything."
- "Claim the shop voucher with code `SVC1` from this shop."
- "What did I order most recently, and where is that package now?"

Example output shape (search):

```text
🛒 Search Results for "wireless mouse"
📊 1 total products | Page 1

1. **Mouse Wireless Silent Click 2.4GHz Unitech PS-105**
   💰 Rp31.920 | 🏷 -68% | ⭐ 4.8 | 🏪 Jakarta Utara | 🆔 shop 7494007749082449870 · item 103095693383
   🔗 https://www.tokopedia.com/unitech-indonesia/mouse-wireless-silent-click-2-4ghz-unitech-ps-105-ergonomis-desain-1600-dpi-plug-play-baterai-aaa-1734600443890141134-1734600798162159566
```

Every tool also returns the same facts as structured fields (`title`, `price`, `itemId`, `modelId`, and so on under `structuredContent`), which is what makes chaining reliable. Writes only happen when you ask in so many words: nothing is added, claimed, liked or followed as a side effect of reading.

### Command line

The same binary is a small CLI. With no subcommand it serves MCP over stdio, which is what your client runs.

| Command | What it does |
|---|---|
| `verdanze` | Start the MCP server over stdio |
| `verdanze install` | Download the Camoucat browser now instead of on first use |
| `verdanze login` | Open a visible window and sign in to Tokopedia once |
| `verdanze doctor` | Check the setup. Add `--login` to also verify the saved session |
| `verdanze --help` | Show help |
| `verdanze --version` | Print the version |

Run any command through `npx -y @farelra/verdanze <command>` if you did not install globally.

### Tools

**Finding products and shops**

| Tool | Purpose |
|---|---|
| `search_products` | Keyword search with filters for price, rating, location and official shops |
| `search_shops` | Find shops by name or username |
| `get_categories` | The category tree, top level or below one category |
| `browse_category` | Products in a category, with paging |
| `get_recommendations` | Products Tokopedia recommends on a product page (similar, and same shop) |
| `get_search_suggestions` | Search completions for partial text, or trending searches with no text |
| `get_flash_sale` | The current flash sale session, prices, discount and claimed stock |

**Product and shop detail**

| Tool | Purpose |
|---|---|
| `get_product_detail` | One product: price, voucher price, brand, condition, category, rating, stock, specs, shipping, seller |
| `compare_products` | Side by side table for 2 to 5 products |
| `get_product_variants` | Every variant with model ID, price and availability. Optional exact stock counts per variant (`includeStock`, narrowable with `match`) |
| `get_product_reviews` | Rating summary per star plus buyer reviews, with paging, star filter and media filter |
| `get_shop_info` | Shop profile: badges, rating, products, followers, chat response, joined date |
| `get_shop_products` | One shop's listings, with sorting and paging |

**Your account (reads, changes nothing)**

| Tool | Purpose |
|---|---|
| `check_login_status` | Whether the saved session is signed in |
| `get_orders` | Your orders by tab (all, to ship, to receive, completed, and more) |
| `get_order_detail` | One order: items, total paid, payment channel, timeline, courier and tracking |
| `get_cart` | Cart grouped by shop, with variant, quantity, prices, model IDs and ticked state |
| `get_my_vouchers` | Vouchers saved in your wallet |
| `get_coins` | Tokopedia coins balance and recent transactions |
| `get_notifications` | Order, promotion and Tokopedia notifications |
| `get_shop_vouchers` | Vouchers a shop is giving away right now |

**Actions (only when you ask)**

| Tool | Purpose |
|---|---|
| `add_to_cart` | Add a product or a specific variant and quantity through the buy box |
| `update_cart_item` | Change a cart line quantity, or remove it with quantity 0 |
| `preview_checkout` | Price chosen cart lines the way the checkout page does, without ordering. Cart ticks are restored afterwards |
| `like_product` | Like or unlike a product |
| `follow_shop` | Follow or unfollow a shop |
| `claim_shop_voucher` | Claim one shop voucher into your wallet by its code |

## Configuration

All settings are optional environment variables. Copy `.env.example` to `.env` in a source checkout, or set them in your MCP client's `env` block.

| Variable | Default | Purpose |
|---|---|---|
| `VERDANZE_DOMAIN` | `www.tokopedia.com` | Storefront domain. Tokopedia is a single-region storefront; any other domain is rejected at startup |
| `VERDANZE_LOCALE` | `id-ID` | Browser locale override |
| `VERDANZE_TIMEZONE` | `Asia/Jakarta` | Browser timezone override |
| `VERDANZE_PROFILE_DIR` | `~/.verdanze/firefox-profile` | Where the signed in browser profile lives |
| `VERDANZE_BROWSER_IDLE_MS` | `300000` | Close the browser after this long without a tool call. `0` keeps it open; the next call reopens it |
| `CACHE_TTL_MS` | `30000` | How long a result stays cached |
| `DEBUG` | unset | Set to `true` to log daemon and browser activity to stderr |

Tokopedia is a single-region storefront, so the browser locale (`id-ID`), timezone (`Asia/Jakarta`) and currency (IDR) are fixed. `VERDANZE_LOCALE` and `VERDANZE_TIMEZONE` override the browser locale and timezone; an invalid value is rejected at startup, as is any domain that is not a tokopedia.com domain. Write tools such as buying and following use the storefront language (Indonesian, with English labels where the page shows them).

## How it works

- Your MCP client talks to a thin frontend (`src/index.ts`). The first client spawns one background daemon (`src/daemon.ts`, detached) and every other client attaches to it over the Unix socket at `~/.verdanze/daemon.sock`.
- The daemon owns the only browser: Camoucat on a virtual display, one persistent profile (`~/.verdanze/firefox-profile`), partly so Tokopedia sees one consistent signed in session instead of a new browser per client.
- Each tool call opens its own tab in that browser, uses it, and closes it. No tab pool, no queue, no waiting for a free slot.
- While a page works, the daemon collects the responses Tokopedia's app fires (product, search, cart, order, and so on) and hands the tool the matching payload. Tools never invent signed requests.
- Every write waits for Tokopedia's own confirmation response before reporting success, and re-checks current state first, so repeating a call that is already satisfied changes nothing.
- The checkout preview is deliberately read only on the checkout page: it ticks and unticks lines on the cart page, clicks Checkout there, reads the figures, leaves, and restores your original cart ticks. If it cannot confirm the ticks were restored, it says so in the result.
- Terminal sign in (`verdanze login`) is the one exception to the daemon model, because it needs a visible window you can type into. Quit your MCP client before running it, so the profile lock is free.
- If the daemon is killed or crashes, the next call respawns it. A call interrupted by the crash is reported as an error and is never replayed automatically, because the first attempt may already have taken effect on Tokopedia; the next call starts clean.

Your saved session, cookies and profile never leave your machine. The only network traffic is between the browser on your machine and Tokopedia.

## Support

Run `verdanze doctor --login` first for most problems: it checks Node, the browser install, the profile, Xvfb, and the saved sign in, and prints a fix for each failure.

For bugs and feature requests, open an issue at <https://github.com/FarelRA/verdanze/issues>. Useful details: the tool name, the exact error text, the output of `doctor`, and what you asked the agent to do. Please do not attach your browser profile, cookies, or anything containing session tokens.

## Roadmap

- Keep pace with Tokopedia page and API changes. The tools are covered by offline tests with canned pages, but live Tokopedia changes can still require updates; fixes land as small, tested changes.

## Contributing

Pull requests are welcome. For major changes, please open an issue first to discuss what you would like to change, and update the tests as appropriate.

Development setup (Node 22.15 or newer):

```bash
npm ci                 # install dependencies
npm run typecheck      # type check src and tests
npm run build          # compile to build/
npm run test:unit      # offline unit tests, no browser, no account, no network
npm run test:e2e       # end to end tests through the real daemon with a fake browser
npm run test:all       # both suites
npm run test:coverage  # both suites under c8, with 90 percent gates on lines, branches, functions and statements
npm run dev            # run the server from source with tsx watch
```

Notes for contributors:

- The unit and end to end suites need no Tokopedia account and no network. The e2e suite injects a stand in Camoucat through Node module hooks and drives canned Tokopedia pages, so it exercises the daemon, the tools and the CLI exactly as production runs them, minus the real browser. Run `npm run build` before the e2e suite, since the CLI tests spawn `build/cli.js`.
- Code layout: `src/daemon.ts` and `src/daemon-client.ts` (the shared daemon), `src/browser/` (context, capture, buttons, config), `src/api/` (capture helpers and response types), `src/tools/` (one module per tool group, with domain submodules), `src/utils/` (formatting, cache, errors), `test/unit/` (one file per area), `test/e2e/` (harness, flows, lifecycle, cli), `test/helpers/` (shared fixtures and the fake DOM).
- Keep one direct way of doing each thing. If a page flow breaks, fix that flow; do not add fallbacks, pools, queues or cooldowns around it.
- Every tool must keep a structured `outputSchema`. New tools belong in `src/tools/` and register themselves in `src/tools/register.ts`.
- CI runs typecheck, build, and the coverage gated test suite on every push and pull request.

## Authors and acknowledgment

Maintained by [FarelRA](https://github.com/FarelRA).

Built with the [Model Context Protocol](https://modelcontextprotocol.io/), [Camoucat](https://github.com/daijro/camoucat), and [Playwright](https://playwright.dev/). Thanks to the Tokopedia and Camoucat teams for the platforms this rides on, and to everyone who reports bugs with a `doctor` output attached.

## License

[MIT](LICENSE). See the `LICENSE` file for the full text.
