import mongoose from 'mongoose';

/**
 * A simulated trade taken from a daily pick. Real market prices, no money.
 *
 * Lifecycle mirrors the order the pick actually describes — a stop-limit above
 * spot — so a trade only fills if price trades through the trigger:
 *
 *   PENDING  order resting, trigger not yet touched
 *   OPEN     filled at the trigger
 *   CLOSED   a barrier was hit, or the order/position expired
 *
 * Booking a fill at pick time instead would assume entries that never happened
 * and flatter every statistic the ledger produces.
 */
const PaperTradeSchema = new mongoose.Schema({
  owner: { type: String, required: true, index: true },
  // MANUAL: the user clicked "Paper trade". SHADOW: recorded automatically for
  // every pick on every screen, so the ledger tests the app's selection rather
  // than the user's selection from it.
  source: { type: String, enum: ['MANUAL', 'SHADOW'], default: 'MANUAL', index: true },
  // Position in the picks list when recorded — what rank calibration buckets on.
  rank: Number,
  // Round-trip friction fixed when the trade is opened, so a later change to
  // the default cannot silently restate past results. Absent = gross.
  costPct: Number,
  ticker: { type: String, required: true, uppercase: true, index: true },
  status: { type: String, enum: ['PENDING', 'OPEN', 'CLOSED'], default: 'PENDING', index: true },

  // The order, exactly as the pick proposed it.
  triggerPrice: { type: Number, required: true },
  stopPrice: { type: Number, required: true },
  profitTarget: { type: Number, required: true },
  shares: { type: Number, required: true, min: 0 },
  pickedAt: { type: Date, default: Date.now },
  pickedPrice: Number,

  // Filled in by the resolver.
  entryDate: String,
  entryPrice: Number,
  exitDate: String,
  exitPrice: Number,
  barrierHit: { type: String, enum: ['TARGET', 'STOP', 'TIME', 'UNFILLED', null], default: null },
  returnPct: Number,
  rMultiple: Number,
  benchReturnPct: Number,
  resolvedAt: Date,

  // The pick's own metadata, kept so the ledger can later answer whether a
  // higher rank score actually predicted a better outcome.
  rankScore: Number,
  stage: Number,
  rsRating: Number,
  pattern: String,
  compositeScore: Number,
  probabilityOfProfit: Number,
  horizon: String,
}, { timestamps: true });

PaperTradeSchema.index({ owner: 1, status: 1 });

export default mongoose.models.PaperTrade || mongoose.model('PaperTrade', PaperTradeSchema);
