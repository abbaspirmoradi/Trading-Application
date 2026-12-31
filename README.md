# Multi-Agent Trading Terminal

A full-stack MERN application that analyses NASDAQ equities through eight independent
analytical agents — every one running on observed market data — reviews your actual
holdings, and screens the market daily for candidates, producing risk-bounded execution
contracts rather than opinions.

The system is opinionated about one thing above all: **risk rules cannot be outvoted.**
No amount of bullish consensus buys a Stage 4 downtrend, and no conviction level exceeds
the 5% single-idea ceiling.

---

## Contents

- [Quick start](#quick-start)
- [UI guide — every screen explained](#ui-guide--every-screen-explained)
- [Data provenance](#data-provenance)
- [The eight agents](#the-eight-agents)
- [Decision pipeline](#decision-pipeline)
- [Portfolio Advisor](#portfolio-advisor)
- [Daily Picks](#daily-picks)
- [Backtesting & audit](#backtesting--audit)
- [How much to trust each number](#how-much-to-trust-each-number)
- [Accounts & security](#accounts--security)
- [Deployment](#deployment)
- [API reference](#api-reference)
- [Configuration](#configuration)
- [Testing](#testing)
- [Scope notes](#scope-notes)

---

## Quick start

```bash
npm run install:all          # backend + frontend

npm run dev:backend          # terminal 1 -> http://localhost:4000
npm run dev:frontend         # terminal 2 -> http://localhost:5173
```

Open **http://localhost:5173**, create an account, enter your account equity, and add your
holdings. No database, message broker or API key is required.

The active configuration uses **real daily price data** from Yahoo Finance, which needs
network access. Set `MARKET_DATA_PROVIDER=synthetic` in `backend/.env` to run fully
offline. Either way, read [Data provenance](#data-provenance) before treating any number
on screen as fact.

```bash
npm test        # 39 unit tests — engine maths, veto rules, barriers, advisor, screener, macro, caveats
npm run smoke   # 30 end-to-end API tests (backend must be running)
```

---

## UI guide — every screen explained

### Sign in / Create account

The gate. Registration asks for **account equity**, and it is not cosmetic: every risk
limit, position size and heat calculation in the system is a percentage of that number.
Without it the advisor has no denominator.

Sessions are JWTs held in `localStorage` and last 30 days. Each account has its own
portfolio, holdings and analysis history — fully isolated from any other account.

### Header (always visible)

| Element | What it does |
|---|---|
| **Ticker box + Analyse** | Runs the full agent pipeline on any symbol. Disabled below three active agents, because the orchestrator refuses to decide without quorum. |
| **Equity / Heat pill** | Live account equity and portfolio heat. Heat turns amber past 4% and red past the 6% ceiling. Click it to open the Risk & Stress modal. |
| **Sign out** | Ends the session. |
| **Tabs** | Analysis · My Portfolio · Daily Picks. |

### Market Overview (all tabs)

A horizontal strip of watchlist quotes; click any to analyse it. Below sits the macro bar
— 10Y yield, DXY, VIX, VXN, 2s10s curve, high-yield spread, net new highs, oil, gold —
which is exactly what the Intermarket agent reads.

Two badges matter here:

- **`PRICES LIVE`** (green) or **`SIMULATED DATA`** (amber) — whether the data is real.
- **`live`** / **`modelled`** on the macro row — the macro feed's own provenance.
- **`live` / `disconnected`** — WebSocket health. Note this reports *connection* health,
  not price movement: the feed is daily closes, so the number itself won't tick intraday.

### Agent Control Panel (all tabs)

The eight agents as individually toggleable cards.

- **Select All / Reset / Clear All** — bulk controls.
- **Cluster chips** (Technical, Quant, Macro, Risk, Execution) — toggle a whole cluster;
  each shows `on/total`.
- **`X of 8 Agents Active`** — green at quorum, amber below three, red at zero.
- **Per-card status** — `READY`, `COMPUTING`, `COMPLETE`, `ERROR`, `INACTIVE`.
- **`MODELLED` badge** — appears only under the synthetic provider, marking an agent whose
  inputs are generated. Under live data no agent carries it.

Your selection persists across reloads: an agent configuration is a deliberate choice.

---

### Tab 1 — Analysis

Deep-dive on a single symbol.

**Executive Decision Card.** The verdict, colour-coded by action (emerald buy, amber hold,
rose sell/short):

- **Composite / Confidence / P(profit)** — weighted consensus on [-100, +100], confidence
  adjusted for how much agents actually agree, and the meta-model's calibrated probability
  that the profit target is reached before the stop.
- **Two gauges** — composite conviction (centre-origin, so direction is visible at a
  glance) and directional agreement.
- **Veto banners** — every triggered rule, red for BLOCK and amber for downgrade, each
  showing its size multiplier and the reason.
- **Position Sizing** — suggested shares, allocation, % of equity, dollars at risk, full
  Kelly f\*, the fractional multiplier, and **which constraint actually bound** the size.
- **Execution Plan & Triple Barrier** — order type, trigger, limit, stop (with its
  structural basis), two profit targets, time barrier, reward:risk and slippage allowance.
- **Executive Summary** — the reasoning in plain sentences.
- **Meta-Model panel** — the classifier's raw probability, training sample count, base
  rate, in-sample accuracy, Brier score, and the features that pushed the call. Shown so
  the model can be doubted rather than trusted blindly.

**Price & Stage Structure.** Price with the 50-day and 30-week (150-day) moving averages,
volume histogram, and dashed overlays for the live trigger, stop and targets. The Stage
badge (1 Basing / 2 Advancing / 3 Topping / 4 Declining) is colour-coded. Range switches:
120d / 250d / 500d.

**Cluster Consensus.** A radar of average score per cluster, a bull/neutral/bear tally,
score dispersion, and a note of how many gatekeepers were excluded from the vote.

**Agent Breakdown.** One card per agent — score bar with centre origin, signal, confidence,
consensus weight and contribution. Expand for that agent's metrics, its full reasoning
trace, and where relevant a purpose-built visual (the fractional-differentiation
stationarity sweep, the correlation bars, the news list). Gatekeepers are labelled as
such and sort last.

**Walk-Forward Audit.** Runs the backtest on demand — see [Backtesting](#backtesting--audit).

---

### Tab 2 — My Portfolio

Where your holdings become actions.

**Add a holding.** Ticker, side, shares, entry, stop, optional target and thesis. Blur the
ticker field and it fetches the live quote and pre-fills a sensible entry and stop. It
shows the dollar risk between entry and stop as you type.

A **stop is mandatory**. The entire risk engine — heat, sizing, R-multiples, every exit
rule — is defined relative to where you get out. A position without one cannot be measured.

**Portfolio Review.** Press *Re-run review* and every active agent runs across every
holding. You get:

- **Headline** — one sentence: emergencies first, otherwise what needs attention, otherwise
  an explicit "no action required".
- **Seven metrics** — equity, cash, open P&L, deployed %, heat (against its limit),
  drawdown from peak, and total dollars at risk if every stop hit at once.
- **Diversification strip** (2+ holdings) — average pairwise correlation and the
  **effective number of independent bets**. Four holdings that behave like 1.4 bets is the
  single most useful number on the page.
- **Action list** — every alert, sorted by severity, each with a title, the evidence, and a
  concrete *What to do*. See the [alert catalogue](#portfolio-advisor).
- **Holdings table** — verdict badge (EXIT / TRIM / HOLD / ADD), shares, entry, current
  price, P&L, **R-multiple**, stage, RS rating, portfolio weight, and current stop with any
  suggested improvement (`140.00 → 193.47`). Two inline actions: **raise the stop** to the
  suggested level, or **close the position**.

**Risk & Stress modal** (via the header pill) — heat meter, allocation pie, the full N×N
correlation matrix colour-coded against the 0.70 veto threshold, and four scenario shocks
(NASDAQ −5%, −10%, a +50bp rate shock, VIX to 35) showing estimated P&L and which
positions would stop out.

---

### Tab 3 — Daily Picks

The screen: 52 liquid NASDAQ names, every active agent, ranked.

**Market breadth** sits on top — how many names are in each Weinstein stage, and a tone
(Broad advance / Mixed / Narrow / Defensive) with what it means for entries. Context first:
the same setup is worth more in a broad advance than a defensive tape.

**Ranked picks.** Each row shows rank, ticker, price, action, a rank-score bar, RS rating,
stage, reward:risk, detected pattern, and a `fresh breakout` flag. Expand for entry
trigger, stop, target, suggested size, allocation, P(profit), the rationale, and a
breakdown of **every component of the rank score** so a pick can be argued with. Two
buttons: full analysis, or add it straight to your portfolio at the suggested size.

**Strong, but held back.** Names that scored well but were stopped by a specific rule, with
the rule named (`CORRELATION_OVER_CONCENTRATION`, `VOLUME_UNCONFIRMED`, …). This category
exists so "good but blocked" is visible rather than silently dropped — the rule may clear.

**Avoid.** Stage 4 declines and deeply negative composites.

If nothing qualifies, it says so plainly. An empty list is a real answer.

### Paper trading

Each pick carries a **Paper trade** button beside *Add shares*. It rests a simulated order
at the pick's trigger — real prices, no money — and the ledger below the picks tracks it:

```
PENDING  order resting, trigger not yet touched
OPEN     price traded through the trigger; filled there
CLOSED   target, stop, time barrier, or UNFILLED if it never triggered
```

Two deliberate choices make the numbers honest. A trade **only fills if price actually
trades through the trigger**, because booking a fill at pick time would assume entries that
never happened. And **unfilled orders are reported separately** rather than as break-even
trades, so the fill rate shows how often a pick never became a trade at all. A bar touching
both barriers is scored as the stop, matching the backtest.

Reading the ledger resolves it against the latest bars, so there is no scheduler to run.
Below 30 resolved trades it says so instead of showing a win rate as if it meant something.

Gaps are modelled: a bar that *opens* beyond a barrier fills at the open, not the barrier.
This matters more than it sounds — measured across six liquid names over five years,
**15.6% of stop touches gapped straight through the stop**, with slippage up to 21%.
Booking those at the stop price understates losses and overstates the drawdown benefit the
strategy appears to offer, so the same correction is applied in the pooled backtest.

`shortcut:` no spread or commission, and an entry still fills at the exact trigger even
when the bar gapped past it. Good enough to judge directional merit; add a cost model
before treating the return as realisable.

---

## Data provenance

Under the live provider, **every input is observed market data.** Three agents that
depended on fundamentals, options chains and news feeds were removed rather than left
running on generated inputs — a coherent argument from simulated premises is worse than no
argument at all, and no honest free source for those feeds exists.

| Feed | With `yahoo` | With `synthetic` |
|------|--------------|------------------|
| Price / volume / benchmark | **Real** — daily bars, up to 20 years | Generated |
| Macro — VIX, VXN, 10Y, 3m bill, DXY, oil, gold | **Real** — live from Yahoo | Generated |
| Market breadth | **Real** — derived from the screening universe | Generated |
| Credit stress | **Real proxy** — 20-day HYG vs LQD | Generated |

Provenance is bound to each cached fetch, not to the symbol, so a failed request for one
window size can never relabel a valid, still-cached fetch for another. A `PRICES LIVE` /
`SIMULATED DATA` badge in the Market Overview header states which mode is active, and any
agent reading a generated feed carries a `MODELLED` tag — under `yahoo`, none do.

### Two honest labels in the macro feed

The field names encode their own caveats rather than overstating precision:

- **`yieldCurve3m10s`, not 2s10s.** Yahoo exposes no reliable 2-year series, and
  interpolating one would be fabrication dressed as data. The 3m/10y spread is a
  well-established recession indicator in its own right.
- **`creditStressProxy`, not an OAS.** The actual high-yield option-adjusted spread is a
  licensed series. This measures the same phenomenon — high yield underperforming
  investment grade — as 20-day relative performance of HYG against LQD.

Two further limits: Yahoo returns **daily bars from the last completed session**, so nothing
here is intraday or real-time. And it is an unofficial endpoint — no SLA, rate limits, no
commercial licence. Production needs a paid feed.

When live data is requested and a fetch fails, the request **errors with HTTP 502** rather
than substituting invented prices. `ALLOW_SYNTHETIC_FALLBACK=true` trades that strictness
for resilience, flagging the result `degraded`.

The **test suite deliberately stays on synthetic data** (it never loads `.env`), keeping
all 39 unit tests hermetic, offline and deterministic.

---

## The eight agents

Every agent implements one contract — `analyze(ctx)` returning
`{ score: -100..100, confidence: 0..1, signal, reasoning[], metrics{}, payload{} }` — and
runs in isolation: a failing agent becomes an `ERROR` card and drops out of the consensus
rather than aborting the run.

| # | Agent | Cluster | What it computes |
|---|-------|---------|------------------|
| 1 | **Weinstein Stage** | Technical | 30-week MA on weekly bars, its slope in % per week, price position; prior trend separates a base (Stage 1) from a top (Stage 3). Source of the Stage 4 veto |
| 2 | **Chart Pattern** | Technical | Swing-pivot skeleton, then cup-with-handle, double bottom, head & shoulders (both polarities) and flat base — each with breakout level, measured-move target and invalidation |
| 3 | **Volume & Order Flow** | Technical | Most recent 50-day breakout and its volume vs the 20-day average (1.5× required), up/down volume ratio, pullback dry-up, tick-rule order-flow imbalance |
| 4 | **Relative Strength** | Technical | Mansfield RS vs QQQ, IBD-style 1–99 rating via a normal CDF on weighted relative performance, RS-line new highs, MACD/RSI state, bearish divergence |
| 5 | **Fractional Differentiation** | Quant | Sweeps d from 0.05 to 1.0 and picks the *minimum* order passing an ADF test — maximum memory subject to stationarity. Plus dollar bars and an aggressor metric |
| 6 | **Intermarket & Macro** | Macro | Live yields, DXY, VIX/VXN, 3m/10y curve, credit-stress proxy and universe breadth into a risk-on/off composite and a tech-multiple headwind score; runs the threat radar |
| 7 | **Portfolio Risk** | Risk | N×N correlation against open positions, portfolio heat, per-trade dollar ceiling, position-cap headroom. **Gatekeeper** |
| 8 | **Triple Barrier & Exit** | Execution | Volatility-adjusted target, structural stop (reaction low / rising 30-week MA) preferred over ATR, vertical time barrier. **Gatekeeper** |

**Removed:** CAN SLIM Growth (needed fundamentals), Geopolitical & News (needed a news
feed), Options & Gamma (needed an options chain). Their scaffolding is gone rather than
disabled. Restoring any of them means writing the class against a real data provider and
adding one line to `agents/index.js`.

### Voters vs gatekeepers

Risk and Execution agents **do not vote on direction**. A risk agent scoring +100 means
"this breaches no limit" — permission, not a reason to be long. Letting it vote would
inflate the composite of every idea analysed against an empty portfolio. They still veto
and still drive sizing.

---

## Decision pipeline

```
1. Quorum validation      minimum 3 active agents; cluster coverage recorded
2. Confidence matrix      score/100 × base weight × confidence × rolling performance
3. Entry resolution       where the order would actually fill
4. Veto engine            hard rules that cannot be outvoted
5. Meta-labelling         P(target before stop) from a fitted classifier
6. Kelly sizing           f* = (p(b+1)-1)/b, scaled and capped
7. Execution contract     order type, trigger, limit, stop, targets, time barrier
```

**Entry resolution precedes barrier construction**, and the ordering matters: a stop, a
target and a reward:risk ratio only mean anything relative to the price you actually get
filled at. Three modes:

- `STOP_LIMIT` — a breakout trigger sits ahead of spot and within 8%
- `LIMIT` — price is already through the trigger; enter at market
- `WATCH` — the trigger is more than 8% away. No order is generated; the levels shown are
  explicitly *projected*, anchored at the trigger. Buying a stop 30% above the market is
  how a detected pattern becomes a fictional entry.

### Veto rules

| Code | Severity | Trigger |
|------|----------|---------|
| `STAGE_4_VETO` | **BLOCK** | Long entry while Weinstein reports Stage 4 |
| `STAGE_2_SHORT_VETO` | **BLOCK** | Short against a confirmed Stage 2 advance |
| `PORTFOLIO_HEAT_BREACH` | **BLOCK** | Aggregate open risk at the 6% ceiling |
| `CORRELATION_OVER_CONCENTRATION` | **BLOCK** | Correlation > 0.70 to a *distinct* holding |
| `POSITION_CAP_REACHED` | **BLOCK** | Existing holding already fills the 5% ceiling |
| `REWARD_RISK_FLOOR` | **BLOCK** | Reward:risk below 1:1 |
| `STAGE_3_DISTRIBUTION` | ×0.35 | Topping pattern — no new longs |
| `VOLUME_UNCONFIRMED` | ×0.5 | Breakout below 1.5× average volume |
| `INTERMARKET_THREAT_RADAR` | ×0.5 | Yields spiking with VIX > 25 |
| `REWARD_RISK_SUBOPTIMAL` | ×0.6 | Reward:risk below the 1.8:1 target |

Downgrade multipliers compound; any BLOCK zeroes the size.

### Meta-labelling

The primary model decides **direction**; the meta-model decides **whether to take the bet
and how big**. It is a logistic regression fitted at request time on the ticker's full
history (up to 20 years), labelled by the triple-barrier method, with three corrections
from López de Prado:

- **Sample uniqueness** (Ch. 4) — each label is weighted by its average uniqueness over its
  lifespan, and the sum of uniqueness is reported as the *effective* sample size. At a
  252-day horizon, 4,500 labels are roughly 70 independent observations, and the UI says so.
- **Purged holdout with embargo** (Ch. 7) — accuracy is reported on a time-ordered test set
  separated from training by one full horizon. In-sample accuracy is shown beside it,
  labelled as such.
- **Skill-proportional shrinkage** — the displayed probability is pulled toward the base rate
  in proportion to out-of-sample lift over the majority-class baseline. Under two points of
  lift earns no trust; ten earns full trust. A model that cannot beat "always guess the
  common class" shows the base rate, with its fitted value struck through beside it.

Degenerate cases (too few labels, single-class, fewer than 15 effective observations) fall
back to the base rate rather than pretending to a fitted model.

### Position sizing

```
f* = (p(b+1) - 1) / b   →  × 0.25 (quarter-Kelly)  →  capped by:
                              1. per-trade risk ceiling (1% of equity)
                              2. absolute position ceiling (5% of equity)
                              3. remaining portfolio heat budget
```

Whichever binds first wins, and the response names it. A negative Kelly sizes to zero.
Stops are never placed closer than 0.8× ATR — a stop inside the noise band gets whipsawed
out by an ordinary session and flatters the reward:risk ratio.

---

## Portfolio Advisor

Runs the full pipeline over every holding and converts results into actions. Severity
ordering is deliberate: capital preservation outranks opportunity.

### Alert catalogue

| Severity | Code | Fires when |
|---|---|---|
| **CRITICAL** | `STOP_BREACHED` | Price is through your stop. Nothing else matters. |
| **CRITICAL** | `STAGE_4_BREAKDOWN` | Holding has entered a Stage 4 decline |
| **CRITICAL** | `PORTFOLIO_HEAT_BREACH` | Aggregate risk at the 6% ceiling |
| **CRITICAL** | `DRAWDOWN_DELEVERAGE` | Account 5%+ below peak — halve size until a new high |
| **WARNING** | `STAGE_3_DISTRIBUTION` | Advance stalling, MA flattening |
| **WARNING** | `TIME_BARRIER_EXPIRED` | Past its window and under 1R — dead money is a real cost |
| **WARNING** | `OVERSIZED_RISK` | Position risks more than 1.5× the per-trade policy |
| **WARNING** | `CONCENTRATION` | Position exceeds the single-idea ceiling |
| **WARNING** | `THESIS_DETERIORATING` | Consensus turned negative before any hard rule fired |
| **WARNING** | `CORRELATION_CLUSTER` | Two holdings correlate above 0.70 |
| **WARNING** | `PORTFOLIO_UNDIVERSIFIED` | Average pairwise correlation above 0.6 |
| **WARNING** | `PORTFOLIO_HEAT_ELEVATED` | Past 75% of the heat budget |
| **WARNING** | `LEVERAGE_IN_USE` | Gross exposure over 100% of equity |
| **OPPORTUNITY** | `TARGET_REACHED` | Profit target hit |
| **OPPORTUNITY** | `TRAIL_STOP` | Structure has moved up — raising the stop locks in gains |
| **OPPORTUNITY** | `ADD_TO_WINNER` | Every rule still passes and headroom remains |
| **INFO** | `LOW_DEPLOYMENT` | Under 20% deployed |

**Verdicts** are the strongest action implied: `EXIT` (breached stop or Stage 4), `TRIM`
(distribution, target, concentration, time barrier, oversized), `ADD`, else `HOLD`.

**Effective bets** = `N / (1 + (N-1) × average correlation)`. At an average correlation of
1.0 that collapses to 1 — which is the honest reading of a book that moves as one.

---

## Daily Picks

A name reaches the picks list only if it clears **every hard veto**. High conviction with a
blocking veto is not a "strong buy with a caveat" — it is not a buy.

Rank score components (all disclosed per pick):

| Component | Weight | Measures |
|---|---|---|
| `consensus` | 30% | Weighted agent composite |
| `probability` | 25% | Meta-model calibrated odds |
| `leadership` | 15% | RS rating |
| `stage` | 15% | Stage 2 only; fresh breakout scores highest |
| `volume` | 8% | Institutional participation |
| `rewardRisk` | 7% | Asymmetry of the actual trade |

Results cache for 15 minutes — a daily screen should behave like one. Screening analyses
two names at a time (`SCREEN_CONCURRENCY`) and only one screen runs per server at once:
a screen peaks at ~320 MB resident with two names in flight and up to ~450 MB with four,
against 512 MB for the whole server on Render's free plan. Cached results never queue.

### How long to hold a pick

Every pick carries an `expectedHold`, shown as a `~Nd` badge on the row and expanded inside
the card. Three figures, because one number hides the shape of the outcome:

| Figure | Source |
|---|---|
| **Typical hold** | Median holding period of backtested trades, scaled by this name's ATR relative to the universe median — barriers are set in ATR multiples, so a volatile name reaches one in fewer calendar days. The scale is clamped to 0.5–2×. |
| **Per-barrier split** | What share of exits were stops, profit targets or the time barrier, and the median days to each. Stops resolve fast, the time barrier slowly; the median sits in the trough between them. |
| **Hard exit** | `BARRIERS.maxHoldingDays` — 252 trading days at the position horizon. Nothing is held past it. |

Measured over 1,656 trades, 2007–2025, 52 names, position horizon, net of costs with
next-open fills:

| Exit | Share | Median hold |
|---|---|---|
| **Stop** | 55.0% | 28 days |
| **Profit target** | 41.4% | 77 days |
| **Time barrier** | 3.6% | 252 days |
| *All trades* | — | *53 days (90th pct 171)* |

Read that as: **the most likely single outcome is being stopped out inside six weeks.** A
pick is more often a month-long loss than a four-month gain, which is what a 45% win rate
looks like from the inside. The 252-day ceiling is real but rarely reached — fewer than one
trade in twenty survives to it.

These come from `strategyValidation.holdingPeriod` in `config/calibration.json`. Until
`npm run calibrate` has been run against the current barrier profile, the card says the
holding period is **not yet calibrated** rather than estimating one.

### Forward test: every pick, automatically

The **Forward Test** panel on the Daily Picks tab is a shadow ledger. Each time the screen
runs for a signed-in user, every pick is recorded as a simulated buy-stop at its trigger,
then resolved against real daily bars with the same rules as the backtest:

- **Fills are honest.** An order fills only when a later session trades through the
  trigger, never on the pick date itself. A session that opens above the trigger gapped
  through it and fills at that open. Unfilled orders expire after 20 sessions and are
  reported separately, not as break-even trades.
- **Exits are honest.** A bar touching both barriers counts as the stop, and a bar opening
  beyond a barrier exits at the open.
- **Returns are net.** Each trade stores the round-trip cost it was opened under
  (`costPct`, 0.20% by default), so changing the default later cannot restate old results.
- **Every closed trade has a QQQ leg** over its own entry-to-exit window, so its excess is
  in the same units as the backtest headline (+1.05% per trade, not significant).
- **One open shadow trade per name.** A name that stays on the list for a month is counted
  once, at the rank it held when it was first recorded, and repeated Re-screen clicks add
  nothing.

The main question it answers is **whether rank 1 beats rank 10.** Resolved trades are grouped
into ranks 1–3, 4–6 and 7+, and the top group is compared with the bottom group using a
bootstrap interval:

| Verdict | Meaning |
|---|---|
| `INSUFFICIENT` | Fewer than 15 resolved trades in the top or bottom bucket. The order is untested; read the list as unordered. |
| `NO_DIFFERENCE` | The interval includes zero. So far the order is indistinguishable from noise. |
| `RANK_PREDICTS` | Top ranks beat bottom ranks and the interval excludes zero. |
| `RANK_INVERTED` | Lower ranks did better. The ranking points the wrong way. |

This is the only test of the **full agent pipeline**. The pooled backtest tests a
simplified rule (trend + relative strength), not the ensemble, vetoes and meta-model that
actually produce the picks. Expect it to take months: at a median hold of ~53 days, 15
resolved trades per bucket needs several weeks of daily screening before any verdict is
possible. Manual paper trades (the **Paper Trade Ledger** below it) are kept separate,
because they measure your selection from the list, not the list itself.

`GET /api/portfolio/paper/shadow` returns the statistics, rank calibration and latest 100
trades.

### Automatic daily screen

The server screens every account once per trading day at **16:30 New York time**, half an
hour after the close so the day's bar is final. Without it, the pick history and the forward
test would only cover the days someone happened to open the tab.

- **Weekends and holidays** need no calendar: if QQQ has no bar dated today, there was no
  session, and nothing runs.
- **Once a day.** "Already done" is read from the account's latest snapshot, so a restart
  in the evening neither skips nor repeats the day, and a manual Re-screen after 16:30 counts
  as that day's record. A screen taken *during* the session does not, because it used an
  unfinished bar.
- **Partial screens are not recorded.** If fewer than 95% of the universe loads (usually
  Yahoo rate-limiting), the screen still returns, but nothing is written to the snapshot
  history or the shadow ledger, and the next 15-minute tick retries until 23:30. Yahoo
  fetches retry twice on 429 and 5xx before giving up on a name.
- `DAILY_SCREEN=off` disables it.

**On Render's free plan the server sleeps when idle, so the timer does not fire.** Three
ways round it:

1. Upgrade the service to `starter` (`plan:` in `render.yaml`).
2. Have any free external cron service request the site shortly after 16:30 New York on
   weekdays. Waking the server is enough, because the first check runs a minute after boot.
3. Run `npm run daily-screen` from a cron job with database access. It applies the same
   timing rules; `npm run daily-screen -- --force` ignores the clock, for testing.

### Why the list changed since last time

Each screen is persisted as a `PickSnapshot` — every analysed name, not only the picks,
because a name that left can only be explained if the record still holds the row it left
behind. The next run diffs against it and reports:

- **Turnover %** — the share of the current picks that are new. This is the headline,
  because it is a property of the *list*: a top ten that reshuffles completely between runs
  is tracking short-term noise, and at ≥60% the panel says so and turns amber.
- **Entered / left / moved**, each with the rank-score component that moved most
  (`probability +12.4`), so a change in position has a named cause rather than appearing
  arbitrary.
- **Why a name left** — a stage transition, a newly-triggered veto, an action downgrade, or
  simply being outranked, distinguished rather than lumped together.

Snapshots are per-user, as are screen caches: position sizing and the portfolio-heat vetoes
are computed against the caller's own book. An anonymous caller gets a screen with no
snapshot written and no comparison. The first ever run reports *no comparison* rather than
zero churn — nothing to compare against is not the same as nothing changed.

---

## Backtesting & audit

`POST /api/backtest` runs a rolling walk-forward (252-bar train / 63-bar test) reporting
**out-of-sample statistics only**, then a Monte Carlo permutation test: the return series
is shuffled and the identical rule re-run to build the null distribution.

The audit is deliberately unflattering. On sample data a 36.8% return with a 2.62 Sharpe is
reported `SPURIOUS` (p = 0.33) because the same rule earns ~25% on shuffled noise. A suite
that only confirms your strategy is worse than no suite at all.

Bias controls: no look-ahead, out-of-sample-only statistics, conservative tie-breaking (a
bar spanning both barriers scores as a stop), and an explicit in-sample vs out-of-sample
degradation figure.

---

## How much to trust each number

The system measures itself and puts the result beside every signal. The panel titled
**"Before you act on this"** on the decision card is not boilerplate — each line is computed,
either from the decision (the meta-model's own validation, which inputs were generated) or
from `config/calibration.json`, which `npm run calibrate` regenerates by running the whole
system across the universe. The calibration date travels with the caveats, so a stale
measurement is visible as stale.

### What the calibration found

> Measured 2026-12-31 by `npm run calibrate` with gap fills modelled.
> (2007–2025, 52 names, position horizon)

**The arithmetic is trustworthy.** Heat, R-multiples, correlation, effective bets, sizing
caps, stop distances — these are measurements of numbers you supplied, covered by 59
tests. Rely on them.

**The composite score overstates its own breadth.** The six voting agents behave like
**2.81 independent opinions**; the trend-following cluster correlates at r = 0.63–0.85, so
"six agents agree" is mostly one view restated. The decision card shows
`6 agents ≈ 2.8 independent` under the composite.

**The chart-pattern detector over-fires.** "Double Bottom" is detected in **54%** of the
universe. A pattern found in most charts carries almost no information; the card says so
whenever that pattern is the one detected.

**The meta-model has no out-of-sample skill on most names.** Its 4,500 training labels
contain only ~60–80 effectively independent outcomes once 252-day overlapping windows are
corrected for (López de Prado's sample uniqueness). On a purged, embargoed holdout it
fails to beat "always predict the majority class" for most names. Because you asked to keep
the number on screen, `P(profit)` is now **shrunk toward the historical base rate in
proportion to demonstrated out-of-sample lift** — a model with no skill shows exactly the
base rate, and the discarded fitted value is displayed struck through beside it.

**The primary rule is worse than simply holding, on both dimensions, and has no
statistically significant per-trade edge once it is traded honestly.** Pooled across 1,656
trades with a QQQ benchmark, a bootstrap resampling whole tickers, gap fills modelled, a
0.20% round-trip cost, fills at the next session's open, and entries gated on QQQ being
above its own 200-day average:

```
                     strategy    buy & hold
median CAGR            8.90%       15.70%
median max drawdown   56.91%       66.37%
return per point of DD  0.156        0.237
beat buy-and-hold on   3 / 52 names
per-trade excess       +1.05%  95% CI [-0.03%, 2.20%]   — includes zero
```

Earlier versions of this section reported the per-trade edge as statistically real
(+1.53%, CI [0.46%, 2.70%]). **That was mostly look-ahead.** The backtest filled every
entry at the close of the bar that generated the signal — a price you cannot know until
that bar has closed. The sensitivity runs separate the causes:

| Variant | Trades | Per-trade excess | Beats B&H |
|---|---|---|---|
| **Primary** (costs, next-open fill, regime filter) | 1,656 | **+1.05%** | 3/52 |
| Zero friction, signal-close fill (the old assumption) | 1,662 | +2.02% | 5/52 |
| No benchmark regime filter | 1,713 | +1.13% | 4/52 |
| 120-day time barrier | 1,814 | +1.01% | 4/52 |
| Trailing 30-week exit, no profit target | 976 | +6.59% | 5/52 |
| Benchmarked against SPY | 1,678 | +2.96% | 3/52 |

What the rows say, in order of importance:

- **The signal-close fill was worth ~0.8 points per trade.** Of the 0.97-point gap between
  the zero-friction row and the primary, about 0.2 is the cost charge; the rest is the
  difference between the signal close and the next open. Signals fire on strong days, and
  strong days tend to open higher the following morning.
- **The regime filter does almost nothing here** — it removes 57 trades (3%) and does not
  reduce drawdown. The rule's own trend and relative-strength conditions already rarely
  fire in a bear market, so gating on the index is nearly redundant. And the drawdown comes
  from *holding* positions through a market turn, which an entry filter cannot touch.
- **A shorter time barrier is slightly worse** — it truncates the 41% of trades that reach
  their target at a median of 77 days, not the losers, which mostly stop out at 28.
- **The trailing exit has a far larger per-trade excess but still loses to holding on 47 of
  52 names.** Fewer, longer trades accumulate more excess each, which is a different
  statement from beating buy-and-hold. These variants are reported, not selected between:
  choosing the best row after seeing them would be data snooping.
- **SPY flatters the strategy**, as expected for a NASDAQ universe. QQQ stays the
  benchmark.

Read the remaining exchange proportionally: **43% of the return surrendered to remove 14%
of the drawdown.**

**Survivorship bias flatters everything above.** The universe is today's large caps, which
by construction survived and grew. Buy-and-hold on such names is an unfairly strong
benchmark; on a point-in-time universe the gap would narrow by an unknown amount.

### Recalibrating

```bash
npm run calibrate     # several minutes with live data; rewrites config/calibration.json
```

Run it after changing agents, thresholds, the universe or the horizon. The file is
committed so a fresh clone carries the last measurement.

---

## Dependency security

```bash
npm run verify:live  # checks that need live data: split adjustment, gap exposure, resolver
npm run audit        # audits both packages
npm run audit:fix    # applies non-breaking fixes to both
```

**Do not run `npm audit` or `npm audit fix` from the repository root.** The root
`package.json` only wraps the two real packages and deliberately has no lockfile, so npm
fails there with `ENOLOCK`. The scripts above delegate to `backend/` and `frontend/`, where
the lockfiles live.

### Current state

**Backend: 0 vulnerabilities.** Express and its `qs` / `proxy-addr` dependencies are
patched. These matter because the API is the internet-facing surface.

**Frontend: 7 remaining (5 high, 2 moderate), all build-time only.** Every one lives in
Tailwind 3's dependency tree — `braces`, `micromatch`, `chokidar`,
`postcss-selector-parser`. Verified consequences:

- They are **devDependencies**. The browser receives only React, Recharts and application
  code; grepping the built bundle for every flagged package name returns zero matches.
- **A deployed instance is unaffected.** The build runs once at deploy time and Render then
  serves static files; none of this code is present at runtime.
- The advisories are denial-of-service in glob and selector parsing, reachable only by
  feeding hostile input to your own build.

**`braces@3.0.3` is the newest published version and is still flagged**, so there is no
patch to pin and `overrides` cannot help. The only route to zero is **Tailwind 4**, which
replaced that engine entirely — a breaking migration (`@tailwind` directives become
`@import`, config moves into CSS, the PostCSS plugin is renamed). That is a deliberate
piece of work, not a security patch.

**Never run `npm audit fix --force` here.** It would bump Tailwind 3 → 4 silently and the
entire stylesheet would stop compiling.

### Build toolchain

`vite` 8 and `@vitejs/plugin-react` 6 (upgraded from 5 and 4). This cleared the only two
advisories with a real exploit path — the `vite` and `esbuild` dev-server issues, where a
malicious page could reach `localhost:5173` while `npm run dev` was running. Vite 8 uses
rolldown, which also cut build time roughly in half.

---

## Accounts & security

- Passwords hashed with **scrypt** (`N=16384, r=8, p=1`) from node's crypto module —
  memory-hard, no native build, timing-safe verification.
- Sessions are **HS256 JWTs**, 30-day expiry. Set `JWT_SECRET` in production; it is
  mandatory when `NODE_ENV=production`.
- Login returns an identical response and comparable timing whether or not the account
  exists, so the endpoint cannot enumerate registered emails.
- The password hash is stripped from every serialised user object.
- Portfolio routes require authentication; analysis routes accept it optionally and fall
  back to a neutral default portfolio for sizing.
- Server-side validation refuses positions the engine would never propose (inverted stops,
  risk beyond the hard ceiling).

**Not hardened for public deployment.** There is no rate limiting, no HTTPS enforcement, no
CSRF protection, no email verification or password reset, and tokens live in
`localStorage`. Treat it as a local single-user tool until those are addressed.


---

## Deployment

A Render Blueprint ships at **`render.yaml`** in the repository root (the default path
Render looks for; point it elsewhere in the dashboard if you move it).

### One service, not two

The blueprint deploys a **single web service**. Express serves the REST API, the WebSocket
and the built React SPA from the same origin, which means:

- no CORS configuration to get wrong,
- the WebSocket inherits the page's host and TLS (`wss://`) automatically,
- no `VITE_API_BASE_URL` to keep in sync between environments.

Splitting it into a static site plus an API service would require all three, and buys
nothing at this size.

### Deploying

1. **Atlas — allow Render to connect.** In Atlas → *Network Access*, add `0.0.0.0/0`.
   Render's outbound IPs are dynamic on the free and starter plans, so an IP allowlist
   cannot work. Access is then controlled by the database user's credentials alone, which
   makes rotating a leaked password the only real remedy.
2. **Atlas — copy the connection string** and add the database name before the query
   string: `…mongodb.net/trading_app?retryWrites=true&w=majority`. Without it Mongoose
   silently writes to a database called `test`.
3. **Render → New → Blueprint**, point it at this repository.
4. Render prompts for **`MONGO_URI`** (declared `sync: false`, so it is never stored in
   git). Paste the string from step 2. **`JWT_SECRET`** is generated automatically and held
   stable across deploys, so sessions survive a redeploy.
5. Deploy. `/api/health` is the health check; the service restarts if it stops returning
   2xx.

### What the blueprint sets

| Variable | Source | Why |
|---|---|---|
| `MONGO_URI` | **dashboard** (`sync: false`) | A connection string is a credential and this repo is public |
| `JWT_SECRET` | **generated** by Render | Strong, stable, nobody has to invent one |
| `NODE_ENV` | `production` | Makes `JWT_SECRET` mandatory and the database non-optional |
| `MARKET_DATA_PROVIDER` | `yahoo` | Real daily prices and macro |
| `ALLOW_SYNTHETIC_FALLBACK` | `false` | Fail loudly rather than serve invented prices |
| `NODE_VERSION` | `22` | Pinned so a Render default bump cannot break the build |

### Two production behaviours that differ from development

- **The database is no longer optional.** In development a missing MongoDB degrades to an
  in-memory store. In production that is not graceful degradation, it is silent data loss —
  every account and position would vanish on the next restart — so the server refuses to
  start without a reachable database.
- **`JWT_SECRET` is mandatory.** Development derives a stable per-machine value; production
  throws without one, so tokens can never be signed with a guessable key.

### Free plan caveats

Render's free tier sleeps after ~15 minutes idle, so the first request afterwards waits for
a cold start (and the screener's first run then repopulates its caches). Upgrade to
`starter` in `render.yaml` to keep it warm.

---

## API reference

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| `POST` | `/api/auth/register` | — | Create an account, returns a token |
| `POST` | `/api/auth/login` | — | Sign in |
| `GET` | `/api/auth/me` | required | Current user + portfolio summary |
| `GET` | `/api/health` | — | Status, drivers, agent count |
| `GET` | `/api/agents` | — | Agent registry with rolling performance |
| `GET` | `/api/pipeline` | — | Machine-readable pipeline description |
| `POST` | `/api/analyze` | optional | Full decision for one ticker |
| `POST` | `/api/analyze/batch` | optional | Watchlist screener (≤25) |
| `GET` | `/api/picks` | optional | Ranked daily candidates |
| `GET` | `/api/chart/:ticker` | optional | OHLCV with MA overlays |
| `GET` | `/api/market/overview` | optional | Quotes + macro + provenance |
| `POST` | `/api/backtest` | optional | Walk-forward + permutation test |
| `GET` | `/api/logs` | optional | Decision audit trail |
| `GET` | `/api/portfolio` | required | Portfolio marked to market |
| `POST` | `/api/portfolio/positions` | required | Open a position |
| `PATCH` | `/api/portfolio/positions/:id` | required | Amend (raise stop, trim) |
| `DELETE` | `/api/portfolio/positions/:id` | required | Close a position |
| `GET` | `/api/portfolio/review` | required | Full advisor review |
| `GET` | `/api/portfolio/stress-test` | required | Correlation matrix + scenarios |

WebSocket at `/ws`: send `{ type: "subscribe", tickers: [...] }` for `quotes` frames and
mirrored orchestration events.

---

## Configuration

`backend/.env`:

| Variable | Default | Effect |
|---|---|---|
| `MARKET_DATA_PROVIDER` | `synthetic` | `yahoo` (real daily bars) or `synthetic` (offline). **Unset means synthetic** — set `yahoo` explicitly; `render.yaml` does |
| `ALLOW_SYNTHETIC_FALLBACK` | `false` | Whether a failed live fetch may substitute generated prices |
| `MONGO_URI` | localhost | Local mongod or an Atlas SRV string. Include the database name. Optional in dev, **required in production** |
| `EVENT_BUS` | `memory` | `memory` or `kafka` |
| `JWT_SECRET` | dev-derived | **Required** in production |
| `MAX_RISK_PER_TRADE_PCT` | `1.0` | Per-idea risk ceiling |
| `HARD_MAX_POSITION_PCT` | `5.0` | Single-idea position ceiling |
| `MAX_PORTFOLIO_HEAT_PCT` | `6.0` | Aggregate open-risk ceiling |
| `KELLY_FRACTION` | `0.25` | Quarter-Kelly |
| `SCREEN_CONCURRENCY` | `2` | Names analysed in parallel per screen. Raise only with memory to spare: 4 peaked at ~450 MB |
| `DAILY_SCREEN` | `on` | `off` disables the automatic after-close screen |
| `ROUND_TRIP_COST_PCT` | `0.20` | Friction charged on every backtested and paper trade. Raise to 1.0–1.5 for a CAD account converting to USD per trade |
| `ENTRY_DELAY_DAYS` | `1` | Sessions between a signal and its fill. `0` reintroduces look-ahead |
| `TRADING_HORIZON` | `POSITION` | `SWING` (weeks–months: 2×ATR stop, 60-day barrier) or `POSITION` (months–years: 4×ATR stop, 252-day barrier, 5 years of context). Sets every barrier and the meta-model's label window |

Every external dependency degrades independently: no Mongo means an in-memory store, no
Kafka means an in-process EventEmitter, no network means synthetic data.

---

## Testing

```bash
npm test        # 39 unit tests, hermetic and offline (~250ms)
npm run calibrate  # measures the system against itself; feeds the on-screen caveats
npm run smoke   # 30 API tests against a running server
```

Coverage includes the Kelly identities, every veto rule, barrier geometry (both
directions), the minimum-stop rule, quorum enforcement, fractional-differentiation
stationarity, synthetic-data determinism, advisor alert priority, screener veto
compliance, auth rejection paths, macro schema compatibility between the live and generated
snapshots, and the invariant that a profit target always sits beyond its entry.

---

## Scope notes

- **Eight agents are implemented**, all on observed data. Three from the original eleven
  were removed because their inputs could not be sourced honestly; the wider taxonomy
  (Financial Health, Earnings Quality, Statistical Arbitrage, Rule Validator, Market Regime,
  Market Tone, Social NLP, Information Bars, Execution Timing) is not built. The registry
  is one list in `agents/index.js` — adding one means writing the class and adding a line.
- **Camunda**: a Camunda-compatible BPMN 2.0 definition ships in
  `backend/workflow/manager-decision.bpmn` (external-task topics on every service task,
  validated well-formed) mirrored by `decisionPipeline.js`. Execution defaults to the
  in-process orchestrator: the pipeline is a sub-second synchronous fan-out with no
  human-in-the-loop steps, so a BPMN engine would add infrastructure and latency without
  buying anything yet. Deploy it when you need external workers or approval gates.
- **RAG**: the qualitative agents consume a normalised `ctx.news` feed — that is the seam
  where a retrieval pipeline over live news and EDGAR filings attaches. No LLM calls are
  made; every agent is deterministic and unit-testable, which is why the suite runs in
  ~100ms.
- **No fundamentals, options or news.** Those feeds need paid or keyed entitlements, and
  the agents that would have consumed them were removed rather than fed generated data.
  Macro stayed because it could be assembled from free, unauthenticated sources.

**This is analytical software, not investment advice.** It places no orders and connects to
no broker. Backtested and synthetic results are not predictive of live performance.
