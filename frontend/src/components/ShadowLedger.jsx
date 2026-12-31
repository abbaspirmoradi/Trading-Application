import React, { useCallback, useEffect, useState } from 'react';
import { FlaskConical, Loader2, RefreshCw, ListOrdered } from 'lucide-react';
import api from '../services/api.js';
import { Stat } from './PaperLedger.jsx';

const VERDICT_STYLE = {
  RANK_PREDICTS: 'bg-emerald-950/30 border-emerald-800/50 text-emerald-200',
  NO_DIFFERENCE: 'bg-amber-950/25 border-amber-800/50 text-amber-200',
  RANK_INVERTED: 'bg-rose-950/30 border-rose-800/50 text-rose-200',
  INSUFFICIENT: 'bg-slate-900/50 border-slate-800 text-slate-300',
};

const VERDICT_TITLE = {
  RANK_PREDICTS: 'The ranking carries information',
  NO_DIFFERENCE: 'The ranking is indistinguishable from noise so far',
  RANK_INVERTED: 'The ranking is pointing the wrong way',
  INSUFFICIENT: 'Rank order not yet tested',
};

const pct = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v}%`);
const tone = (v) => (v == null ? 'flat' : v > 0 ? 'pos' : 'neg');

/**
 * Forward test of the screen itself. Every pick on every screen is recorded
 * here automatically, so unlike the manual ledger below it cannot be skewed by
 * which names were chosen — and it is the only test of whether a higher rank
 * actually means a better trade.
 */
export default function ShadowLedger({ refreshKey = 0 }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.shadowLedger());
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  const s = data?.stats;
  const rc = data?.rankCalibration;

  return (
    <div className="panel">
      <div className="panel-header">
        <div className="flex items-center gap-2 flex-wrap">
          <FlaskConical className="w-4 h-4 text-violet-400" />
          <h3 className="text-sm font-semibold text-slate-200">Forward Test — every pick</h3>
          {s && (
            <span className="text-[10.5px] text-slate-500">
              {s.pending} resting · {s.open} open · {s.filled} resolved · net of {data.costPct}% round trip
            </span>
          )}
        </div>
        <button type="button" onClick={load} disabled={loading} className="btn-ghost flex items-center gap-1.5">
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          {loading ? 'Resolving…' : 'Resolve'}
        </button>
      </div>

      <div className="p-4 space-y-4">
        {error && <div className="text-xs text-rose-400">{error}</div>}

        {s && s.total === 0 && (
          <p className="text-xs text-slate-500 leading-relaxed">
            Nothing recorded yet. Each time the screen runs while you are signed in, every pick is entered here as a
            simulated buy-stop at its trigger — one open trade per name at a time — and resolved against real daily
            bars. Results arrive at the pace of the market: a typical trade takes about two months to close.
          </p>
        )}

        {s && s.total > 0 && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <Stat label="Resolved" value={s.filled} hint={`${s.unfilled} never triggered`} />
              <Stat label="Win rate" value={s.winRatePct == null ? '—' : `${s.winRatePct}%`} tone={s.winRatePct == null ? 'flat' : s.winRatePct > 50 ? 'pos' : 'neg'} />
              <Stat label="Mean return" value={pct(s.meanReturnPct)} tone={tone(s.meanReturnPct)} />
              <Stat label="vs QQQ" value={pct(s.meanExcessPct)} tone={tone(s.meanExcessPct)} hint="per trade, same window" />
              <Stat label="Mean R" value={s.meanRMultiple ?? '—'} tone={tone(s.meanRMultiple)} />
              <Stat label="Fill rate" value={s.fillRatePct == null ? '—' : `${s.fillRatePct}%`} />
            </div>

            <p className={`text-[11px] leading-relaxed ${s.filled < 30 ? 'text-amber-400/90' : 'text-slate-400'}`}>
              {s.verdict} The backtest's equivalent figure is +1.05% vs QQQ per trade, not statistically significant —
              this ledger is how you find out whether the live picks do better than that.
            </p>

            {rc && (
              <div className={`p-3 rounded-lg border ${VERDICT_STYLE[rc.verdict]}`}>
                <div className="flex items-center gap-2 mb-1.5">
                  <ListOrdered className="w-3.5 h-3.5" />
                  <span className="text-xs font-semibold">Does rank 1 beat rank 10? — {VERDICT_TITLE[rc.verdict]}</span>
                </div>
                <p className="text-[11px] leading-relaxed opacity-90">
                  {rc.explanation}
                  {rc.ci95 && ` 95% interval [${rc.ci95[0]}, ${rc.ci95[1]}] points.`}
                </p>
                <table className="w-full text-[11px] mt-2.5">
                  <thead>
                    <tr className="text-slate-500 border-b border-slate-800/70">
                      {['Bucket', 'Resolved', 'Win rate', 'Mean return', 'vs QQQ', 'Mean R'].map((h) => (
                        <th key={h} className="px-2 py-1.5 text-left font-medium">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rc.buckets.map((b) => (
                      <tr key={b.id} className="border-b border-slate-800/40 last:border-0">
                        <td className="px-2 py-1.5 text-slate-300">{b.label}</td>
                        <td className="px-2 py-1.5 tabular-nums text-slate-400">{b.filled}</td>
                        <td className="px-2 py-1.5 tabular-nums text-slate-400">{b.winRatePct == null ? '—' : `${b.winRatePct}%`}</td>
                        <td className={`px-2 py-1.5 tabular-nums ${b.meanReturnPct > 0 ? 'text-emerald-400' : b.meanReturnPct < 0 ? 'text-rose-400' : 'text-slate-500'}`}>{pct(b.meanReturnPct)}</td>
                        <td className="px-2 py-1.5 tabular-nums text-slate-400">{pct(b.meanExcessPct)}</td>
                        <td className="px-2 py-1.5 tabular-nums text-slate-400">{b.meanRMultiple ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-slate-500 border-b border-slate-800">
                    {['Rank', 'Ticker', 'Picked', 'Status', 'Entry', 'Exit', 'Return', 'vs QQQ', 'Outcome'].map((h) => (
                      <th key={h} className="px-2 py-2 text-left font-medium whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {data.trades.map((t) => {
                    const excess = t.returnPct != null && t.benchReturnPct != null
                      ? Number((t.returnPct - t.benchReturnPct).toFixed(1)) : null;
                    return (
                      <tr key={t._id} className="hover:bg-slate-800/30">
                        <td className="px-2 py-1.5 tabular-nums text-slate-500">#{t.rank}</td>
                        <td className="px-2 py-1.5 font-semibold text-slate-100">{t.ticker}</td>
                        <td className="px-2 py-1.5 text-slate-500 tabular-nums">{String(t.pickedAt).slice(0, 10)}</td>
                        <td className="px-2 py-1.5 text-slate-400">{t.status.toLowerCase()}</td>
                        <td className="px-2 py-1.5 text-slate-400 tabular-nums">{t.entryPrice ? t.entryPrice.toFixed(2) : '—'}</td>
                        <td className="px-2 py-1.5 text-slate-400 tabular-nums">{t.exitPrice ? t.exitPrice.toFixed(2) : '—'}</td>
                        <td className={`px-2 py-1.5 tabular-nums font-semibold ${t.returnPct > 0 ? 'text-emerald-400' : t.returnPct < 0 ? 'text-rose-400' : 'text-slate-500'}`}>
                          {t.returnPct == null ? '—' : `${t.returnPct > 0 ? '+' : ''}${t.returnPct.toFixed(1)}%`}
                        </td>
                        <td className="px-2 py-1.5 tabular-nums text-slate-400">{excess == null ? '—' : `${excess > 0 ? '+' : ''}${excess}%`}</td>
                        <td className="px-2 py-1.5 text-slate-400">{t.barrierHit ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {s.total > data.trades.length && (
                <p className="text-[10px] text-slate-600 mt-1.5">
                  Showing the latest {data.trades.length} of {s.total}; the statistics above use all of them.
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
