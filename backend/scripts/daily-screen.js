// Runs the daily screen once, for every account, and exits.
//
//   npm run daily-screen              # respects the 16:30 New York window
//   npm run daily-screen -- --force   # runs now regardless of the clock
//
// The server already does this on a timer. This entry point exists for hosts
// where the server sleeps when idle (Render's free tier), so an external cron
// can trigger the day's run instead.

import 'dotenv/config';
import { connectDB } from '../config/db.js';
import { runDailyScreens } from '../engine/DailyScheduler.js';

const force = process.argv.includes('--force');
await connectDB();
const result = await runDailyScreens({ force });
console.log(JSON.stringify(result, null, 2));
process.exit(0);
