import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardList, Loader2, RefreshCw, CircleDashed, CheckCircle2, Clock } from 'lucide-react';
import api from '../services/api.js';

const STATUS = {
  PENDING: { Icon: CircleDashed, cls: 'text-sky-400', label: 'resting' },
  OPEN: { Icon: Clock, cls: 'text-amber-400', label: 'open' },
  CLOSED: { Icon: CheckCircle2, cls: 'text-slate-400', label: 'closed' },
};

const BARRIER = {
  TARGET: 'text-emerald-400',
  STOP: 'text-rose-400',
  TIME: 'text-amber-400',
  UNFILLED: 'text-slate-500',
};

/**
 * The forward-test ledger. Reading it resolves open trades against the latest
 * bars, so the act of looking is what advances it.
 */
export default function PaperLedger({ refreshKey = 0 }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.paperLedger());
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  const s = data?.stats;

  return (
    <div className="panel">
      <div className="panel-header">
        <div className="flex items-center gap-2">
          <ClipboardList className="w-4 h-4 text-sky-400" />
          <h3 className="text-sm font-semibold text-slate-200">Paper Trade Ledger</h3>
          {s && (
            <span className="text-[10.5px] text-slate-500">
              {s.pending} resting · {s.open} open · {s.filled} resolved
              {data.resolution?.updated > 0 && <span className="text-emerald-400"> · {data.resolution.updated} just advanced</span>}
            </span>
          )}
        </div>
        <button type="button" onClick={load} disabled={loading} className="btn-ghost flex items-center gap-1.5">
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          {loading ? 'Resolving…' : 'Resolve'}
        </button>
      </div>

      <div className="p-4">
        {error && <div className="text-xs text-rose-400">{error}</div>}

        {s && s.total === 0 && (
          <p className="text-xs text-slate-500 leading-relaxed">
            No paper trades yet. Press <span className="text-slate-300">Paper trade</span> on a pick above to rest an
            order at its trigger. It fills only if price actually trades through that level, then resolves against real
            daily bars — no money, real prices. This ledger tracks only the trades you choose; the forward test above records every pick automatically.
          </p>
        )}

        {s && s.total > 0 && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
              <Stat label="Resolved" value={s.filled} />
              <Stat label="Win rate" value={s.winRatePct == null ? '—' : `${s.winRatePct}%`} tone={s.winRatePct > 50 ? 'pos' : s.winRatePct == null ? 'flat' : 'neg'} />
              <Stat label="Mean return" value={s.meanReturnPct == null ? '—' : `${s.meanReturnPct}%`} tone={s.meanReturnPct > 0 ? 'pos' : s.meanReturnPct == null ? 'flat' : 'neg'} />
              <Stat label="Mean R" value={s.meanRMultiple ?? '—'} tone={s.meanRMultiple > 0 ? 'pos' : s.meanRMultiple == null ? 'flat' : 'neg'} />
              <Stat label="Compounded" value={s.compoundedPct == null ? '—' : `${s.compoundedPct}%`} tone={s.compoundedPct > 0 ? 'pos' : s.compoundedPct == null ? 'flat' : 'neg'} />
              <Stat label="Fill rate" value={s.fillRatePct == null ? '—' : `${s.fillRatePct}%`} hint={`${s.unfilled} never triggered`} />
              <Stat label="Profit factor" value={s.profitFactor ?? '—'} />
            </div>

            <p className={`text-[11px] leading-relaxed ${s.filled < 30 ? 'text-amber-400/90' : 'text-slate-400'}`}>
              {s.verdict}
              {s.filled > 0 && ` Exits so far — target ${s.barriers.TARGET}, stop ${s.barriers.STOP}, time ${s.barriers.TIME}.`}
            </p>

            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-slate-500 border-b border-slate-800">
                    {['', 'Ticker', 'Picked', 'Trigger', 'Stop', 'Target', 'Entry', 'Exit', 'Return', 'R', 'Outcome', 'Rank'].map((h, i) => (
                      <th key={i} className="px-2 py-2 text-left font-medium whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {data.trades.map((t) => {
                    const st = STATUS[t.status] ?? STATUS.CLOSED;
                    const { Icon } = st;
                    return (
                      <tr key={t._id} className="hover:bg-slate-800/30">
                        <td className="px-2 py-2"><Icon className={`w-3.5 h-3.5 ${st.cls}`} title={st.label} /></td>
                        <td className="px-2 py-2 font-semibold text-slate-100">{t.ticker}</td>
                        <td className="px-2 py-2 text-slate-500 tabular-nums">{String(t.pickedAt).slice(0, 10)}</td>
                        <td className="px-2 py-2 text-slate-400 tabular-nums">{t.triggerPrice?.toFixed(2)}</td>
                        <td className="px-2 py-2 text-slate-500 tabular-nums">{t.stopPrice?.toFixed(2)}</td>
                        <td className="px-2 py-2 text-slate-500 tabular-nums">{t.profitTarget?.toFixed(2)}</td>
                        <td className="px-2 py-2 text-slate-400 tabular-nums">{t.entryPrice ? t.entryPrice.toFixed(2) : '—'}</td>
                        <td className="px-2 py-2 text-slate-400 tabular-nums">{t.exitPrice ? t.exitPrice.toFixed(2) : '—'}</td>
                        <td className={`px-2 py-2 tabular-nums font-semibold ${t.returnPct > 0 ? 'text-emerald-400' : t.returnPct < 0 ? 'text-rose-400' : 'text-slate-500'}`}>
                          {t.returnPct == null ? '—' : `${t.returnPct > 0 ? '+' : ''}${t.returnPct.toFixed(1)}%`}
                        </td>
                        <td className="px-2 py-2 tabular-nums text-slate-400">{t.rMultiple == null ? '—' : `${t.rMultiple}R`}</td>
                        <td className={`px-2 py-2 font-medium ${BARRIER[t.barrierHit] ?? 'text-slate-500'}`}>
                          {t.barrierHit ?? st.label}
                        </td>
                        <td className="px-2 py-2 tabular-nums text-amber-400/80">{t.rankScore ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function Stat({ label, value, tone = 'flat', hint }) {
  const color = { pos: 'text-emerald-400', neg: 'text-rose-400', flat: 'text-slate-100' }[tone];
  return (
    <div className="p-2.5 rounded-lg bg-slate-900/60 border border-slate-800">
      <div className="stat-label">{label}</div>
      <div className={`text-sm font-bold tabular-nums ${color}`}>{value}</div>
      {hint && <div className="text-[9px] text-slate-600 mt-0.5">{hint}</div>}
    </div>
  );
}
