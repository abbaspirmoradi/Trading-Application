import mongoose from 'mongoose';

/**
 * One screener run, kept so the next run can be compared against it.
 *
 * Without this the screen has no memory: it caches for fifteen minutes and then
 * forgets, which makes "what changed since yesterday, and why" unanswerable.
 *
 * Every analysed name is stored, not only the picks. A name that left the list
 * can only be explained if the record still holds the row it left behind.
 */
const PickRowSchema = new mongoose.Schema({
  ticker: { type: String, required: true },
  // Rank within the picks list; null for a name that did not qualify.
  rank: { type: Number, default: null },
  rankScore: Number,
  rankComponents: { type: Object, default: {} },
  finalAction: String,
  compositeScore: Number,
  probabilityOfProfit: Number,
  stage: Number,
  rsRating: Number,
  price: Number,
  blocked: Boolean,
  heldBackBy: { type: String, default: null },
  pick: { type: Boolean, default: false },
}, { _id: false });

const PickSnapshotSchema = new mongoose.Schema({
  owner: { type: String, required: true, index: true },
  generatedAt: { type: Date, default: Date.now, index: true },
  horizon: String,
  universeSize: Number,
  analysed: Number,
  marketTone: String,
  rows: [PickRowSchema],
}, { timestamps: true });

PickSnapshotSchema.index({ owner: 1, generatedAt: -1 });

export default mongoose.models.PickSnapshot || mongoose.model('PickSnapshot', PickSnapshotSchema);
