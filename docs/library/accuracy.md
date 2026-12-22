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

| Line (down / up)                    | Direction | Comet 0.8.0  | iperf3  |
| ----------------------------------- | --------- | ------------ | ------- |
| 1000 / 1000 Mbit/s, 20 ms, 1% loss  | Upload    | -79%         | -93%    |
| 50 / 50 Mbit/s, 600 ms              | Upload    | -51% to -64% | -49% \* |
| 10 / 0.15 Mbit/s, 45 ms             | Download  | -43% to -44% | -34%    |
| 200 / 200 Mbit/s, 40 ms, 0.5% loss  | Upload    | -39% to -44% | -79%    |
| 300 / 300 Mbit/s, 200 ms, 0.1% loss | Upload    | -10% to -33% | -55%    |
| 1000 / 1000 Mbit/s, 200 ms          | Upload    | -4% to -28%  | -15%    |
| 500 / 500 Mbit/s, 300 ms            | Upload    | -23% to -27% | -40% \* |

\* iperf3's test is too short to rely on from 300 ms of delay.

iperf3 is a native tool that sends as much as the line and the sender's system
allow. It ran once per line on the same rig, for 8 seconds after a 2 second start,
with 8 connections. Comet uploads with up to 24, so it can read higher.

Where iperf3 falls short too, at least part of the miss is the transfer and not the
measurement. Packet loss makes the sender slow down, long delays make it slow to
speed up, and on the 10 / 0.15 line the download's own acknowledgements fill the
upload. A web page can't change any of that.

Lines that change speed are the least certain. A test that sees only part of the
cycle reads that part: in 0.8.0 these readings ran from 45% too low to 43% too
high. Comet usually flags them with a note that the speed varied.

## Compared with other speed tests

Comet's maintainers ran this comparison on 21 December 2026, with Comet 0.7.0. The
24 lines were set aside beforehand and never used to tune that version. Each
direction ran 3 times, and passes only if every reading is within 5% of the true
speed. Of the 48 directions, 38 are steady and scored here.

| Speed test                                   | Passed, as shipped | Passed, without added overhead | Median test time |
| -------------------------------------------- | ------------------ | ------------------------------ | ---------------- |
| Comet 0.7.0, HTTP/1.1, counted by the server | 36 of 38           | same                           | 12 s             |
| Comet 0.7.0, HTTP/2                          | 31 of 38           | same                           | 13 s             |
| Comet 0.7.0, counted in the browser only     | 29 of 38           | same                           | 15 s             |
| LibreSpeed, Go server                        | 9 of 38            | 25 of 38                       | 25 s             |
| OpenSpeedTest 2.5.4                          | 17 of 38           | 23 of 38                       | 32 s             |
| Cloudflare speedtest 1.17.0                  | 14 of 38           | same                           | 38 s             |
| NDT7                                         | 14 of 38           | same                           | 22 s             |

**Added overhead matters here.** LibreSpeed adds 6% to its result and
OpenSpeedTest adds 4%, on purpose, to include the packet headers that a browser
can't see. This page leaves headers out, so both read high against it. The third
column takes that 6% and 4% off again.

BitGauge 0.2.0 ran on only some of the lines. It passed 8 of 20 directions there,
and Comet passed 18.

**On lines that change speed, Comet had no lead.** Of 5 scored directions, Comet
passed 2. As shipped, the others passed 1 each. Without added overhead,
OpenSpeedTest passed 3 and LibreSpeed 2. Comet 0.8.0 improved here, but it hasn't
been compared with the others.

Keep in mind:

- Every tool ran with its default settings and its own server, except Cloudflare's.
  Its client ran against a small local server, not Cloudflare's network, so this
  says nothing about speed.cloudflare.com.
- NDT7 and Cloudflare's test use one connection at a time. That limits them on
  long and lossy lines, and it is how they are meant to work.
- All servers ran on Linux with the network settings NetPulse uses, including BBR.
  Those may suit some tools better than others.
- Lines under about 5 Mbit/s couldn't be scored for any tool, because the
  reference tool, iperf3, didn't read them reliably.
- Five more directions aren't scored for anyone for the same reason. A direction
  held back by packet loss isn't counted as a pass.

Versions: [LibreSpeed](https://github.com/librespeed/speedtest-go/tree/7d69953f8713ac103f7cd9eea4a67a905b3c3bd6),
[OpenSpeedTest](https://github.com/openspeedtest/Speed-Test/tree/f4263546f50694a154fdd27a03000390949068df),
[Cloudflare speedtest](https://github.com/cloudflare/speedtest/tree/564a2c113a0e2c014dc6377c13375524c252c3ee),
[NDT7 server](https://github.com/m-lab/ndt-server/tree/b0588be22c01ff09d8d22f0651dce12228c12894) and
[client](https://github.com/m-lab/ndt7-js/tree/1b6da4cd7743fba0b3bbff5d78815abcc95c87d1),
[BitGauge](https://github.com/leinardi/bitgauge/releases/tag/v0.2.0).

## What this doesn't cover

- Real phones, real Safari and real cellular or satellite links
- HTTPS and HTTP/2 in 0.8.0, which can read differently on lossy lines
- Speed tests you can't host yourself, such as Speedtest.net and fast.com
