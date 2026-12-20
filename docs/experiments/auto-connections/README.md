# Automatic connection count experiment

Keep the 0.6.0 default of one worker per reachable origin, subject to the existing minimum and maximum. This backup branch contains the v4 experiment. V5 exists only as a replay.

The [32-port comparison](v4.md) finished 91 paired trials. Both modes completed all three repeats in 26 conditions. V4 passed 45 of 52 directions against link and fixed 32 passed 43. V4 lost two passes that fixed retained.

- At 50 Mbit/s with 80 ms RTT and 1% loss, auto uploads reached 43.0, 47.9 and 47.2 Mbit/s at 16, 32 and 32 workers. Fixed reached 47.7, 48.1 and 47.9.
- At 300 Mbit/s with 20 ms RTT and 5 ms jitter, auto downloads reached 285.9, 268.5 and 253.9 Mbit/s at 32, 16 and 32 workers. Fixed reached 289.4, 291.2 and 289.1.
- Auto alone passed downloads at 300 Mbit/s and 80 ms RTT, 300 Mbit/s with a 5 ms queue, and 100 Mbit/s with policing. It also gained the 100 Mbit/s Wi-Fi upload. On the clean 300 Mbit/s path every auto run finished at 32, so the results cannot establish an advantage for a smaller final count.

On the two 10 Mbit/s conditions, eight workers passed every repeat in both directions. The mean test took 14.04 seconds and 18.94 MB, compared with 18.57 seconds and 28.70 MB at 32. The [earlier fixed-count sweep](fixed.md) shows the same cost trend.

## Replay

Run `node docs/experiments/auto-connections/replay.mjs` from the repository root to reproduce the [V5 decisions and estimates](v5.md). There are two datasets.

- [Fixed counts](fixed.tsv) contains 72 trials with the older rate statistic. [Probe inputs](probes.tsv) contains the cumulative bytes and eligible milliseconds at each nominal decision tick for its 18 eight-worker trials. Downloads count worker arrivals after the first RTT. Uploads count entire server receipt intervals starting after that RTT and ending by the tick. The client tick time is approximate because receipt times come from the server clock. V5 needs at least 500 ms and two RTTs of traffic. Starting one second into warmup, it opens all remaining origins once the aggregate rate reaches the higher of 16 Mbit/s and 0.2 Mbit/s per millisecond of RTT.
- [Paired measurements](matrix.tsv) contains one row per direction and repeat from the v4 comparison, with the corrected arrival statistic. The automatic and fixed columns keep their own link and paired eight-stream references. Times and data apply to the whole test and appear on both direction rows. The driver logs step times and counts, so the replay knows when v4 first expanded. It cannot reconstruct the rate after an unobserved change of count.

The original high-RTT rule started at 32 even on a 50 Mbit/s path. One upload failed before it had a measured window. V4 stayed at eight in both directions at 200 and 600 ms. A comparison of two adjacent startup bins also missed lossy links. V4 instead doubles after clearing the rate floor and requires more than 10% aggregate growth for a second doubling. Each addition starts a new observation period after skipping one RTT. All workers share the same measurement boundary.
