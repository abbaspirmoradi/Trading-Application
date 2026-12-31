/**
 * Runs `worker` over `items` with a bounded number of concurrent tasks.
 * Screening 60 tickers with unbounded Promise.all would open 60 simultaneous
 * connections to the data provider and invite rate limiting.
 */
export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function run() {
    while (cursor < items.length) {
      const i = cursor++;
      try {
        results[i] = await worker(items[i], i);
      } catch (err) {
        results[i] = { error: err.message, item: items[i] };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

/**
 * Returns a runner that executes async tasks one at a time, in call order.
 * A failed task does not block the tasks queued behind it.
 */
export function serialQueue() {
  let tail = Promise.resolve();
  return (task) => {
    const run = tail.then(() => task());
    tail = run.catch(() => {});
    return run;
  };
}
