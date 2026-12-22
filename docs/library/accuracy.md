# Accuracy

How close Comet gets to the real speed of a line, measured on a test rig.

## How it was measured

- One machine runs the server, headless Chromium and a link between them with a
  set rate, delay, loss and queue. The speed is therefore known.
- The true speed is 95.5% of the link's rate, which leaves out packet headers. On
  a changing line it is the average over the whole cycle.
- The server is NetPulse over plain HTTP/1.1. It counts uploads, and downloads on
  lines with 36 ms of delay or more. Comet counts the rest in the browser. Without
  server counts, expect worse results on long or lossy lines.
- Every line ran at least 3 times, and 8 of the 19 changing lines ran 9 times.
- All three versions ran on the same machine on 22 December 2026.

**These lines are not a blind test.** The rules in 0.7.1 and 0.8.0 were tuned
with most of them in view. The blind results are in the
[changelog](../../CHANGELOG.md), under each version.

## Results

Readings that landed close to the true speed:

| Lines                         | Counts as close | 0.7.0      | 0.7.1      | 0.8.0      |
| ----------------------------- | --------------- | ---------- | ---------- | ---------- |
| Steady, up to 50 ms of delay  | -3% to +1.5%    | 183 of 186 | 183 of 186 | 183 of 186 |
| Steady, over 50 ms            | -3% to +1.5%    | 115 of 142 | 123 of 142 | 122 of 142 |
| With packet loss              | -3% to +1.5%    | 62 of 76   | 62 of 76   | 62 of 76   |
| Speed changes during the test | ±10%            | 79 of 210  | 101 of 210 | 150 of 210 |
| Under 1 Mbit/s                | ±10%            | 30 of 60   | 28 of 60   | 38 of 60   |

- On steady lines, half of all 0.8.0 readings are within 0.2% of the true speed,
  and none is more than 1.5% too high.
- Under 1 Mbit/s, 0.7.1 and 0.8.0 show no value when they can't measure a
  direction. That was 32 readings in 0.7.1 and 22 in 0.8.0. In 0.7.0, 11 readings
  were more than 10% too high, some by many times.
- 0.8.1 doesn't change how speed is measured. It wasn't run on the rig.
- The set of 2.5, 5 and 10 Gbit/s lines is left out, because there the browser is
  often the limit. Two 2.5 Gbit/s lines from another set are included.

## Where it still reads wrong

All misses on steady and lossy lines are too low, and all but one are uploads.
These are the worst in 0.8.0:

| Line (down / up)                    | Direction | Error        |
| ----------------------------------- | --------- | ------------ |
| 1000 / 1000 Mbit/s, 20 ms, 1% loss  | Upload    | -79%         |
| 50 / 50 Mbit/s, 600 ms              | Upload    | -51% to -64% |
| 10 / 0.15 Mbit/s, 45 ms             | Download  | -43% to -44% |
| 200 / 200 Mbit/s, 40 ms, 0.5% loss  | Upload    | -39% to -44% |
| 300 / 300 Mbit/s, 200 ms, 0.1% loss | Upload    | -10% to -33% |
| 1000 / 1000 Mbit/s, 200 ms          | Upload    | -4% to -28%  |
| 500 / 500 Mbit/s, 300 ms            | Upload    | -23% to -27% |

Lines that change speed are the least certain. A test that sees only part of the
cycle reads that part: in 0.8.0 these readings ran from 45% too low to 43% too
high. Comet usually flags them with a note that the speed varied.

## What this doesn't cover

- Real phones, real Safari and real cellular or satellite links
- HTTPS and HTTP/2, which can read differently on lossy lines
- Other speed test servers
