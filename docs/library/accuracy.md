# Accuracy

How close Comet and other speed tests get to a line's real speed, measured on a
test rig where the real speed is known.

## Results

Each test ran 3 times in both directions on 32 blind lines, on 22 and 23 December 2026. A reading passes within 5% of the real speed, or within 10% on lines that
change speed or carry under 1 Mbit/s.

| Speed test                      | Passed           | Steady    | Packet loss | Changing speed | Under 1 Mbit/s | Typical error | Test time |
| ------------------------------- | ---------------- | --------- | ----------- | -------------- | -------------- | ------------- | --------- |
| Comet, unreleased (`d8efd6b`)   | 175 of 192 (91%) | 99 of 105 | 18 of 18    | 43 of 54       | 15 of 15       | 0.5%          | 14 s      |
| Comet 0.8.1                     | 165 of 192 (86%) | 99 of 105 | 18 of 18    | 40 of 54       | 8 of 15        | 0.3%          | 14 s      |
| BitGauge 0.2.0                  | 159 of 192 (83%) | 87 of 105 | 17 of 18    | 42 of 54       | 13 of 15       | 1.2%          | 37 s      |
| LibreSpeed, header share off    | 158 of 192 (82%) | 89 of 105 | 17 of 18    | 41 of 54       | 11 of 15       | 2.1%          | 31 s      |
| NDT7                            | 151 of 192 (79%) | 75 of 105 | 15 of 18    | 46 of 54       | 15 of 15       | 2.2%          | 23 s      |
| OpenSpeedTest, header share off | 140 of 192 (73%) | 78 of 105 | 16 of 18    | 40 of 54       | 6 of 15        | 3.0%          | 31 s      |
| Cloudflare's client             | 128 of 192 (67%) | 67 of 105 | 11 of 18    | 35 of 54       | 15 of 15       | 3.2%          | 40 s      |
| OpenSpeedTest 2.5.4             | 103 of 192 (54%) | 50 of 105 | 8 of 18     | 39 of 54       | 6 of 15        | 6.3%          | 31 s      |
| LibreSpeed, Go server           | 68 of 192 (35%)  | 17 of 105 | 3 of 18     | 38 of 54       | 10 of 15       | 7.0%          | 31 s      |

- **Header share:** LibreSpeed adds 6% and OpenSpeedTest 4%, on purpose, for the
  packet headers a browser can't see. The real speed here leaves headers out, so
  both are also scored with that share taken off.
- **Typical error** is the median distance from the real speed.
- **No value** counts as a miss.

## Where Comet reads wrong

- **Lines that change speed.** A test that sees part of the cycle reads that part.
  With swings that last several seconds, single readings were up to 57% off. NDT7
  passed more of these lines than Comet.
- **Downloads beside a tiny upload.** On 13 / 0.21 and 17 / 0.33 Mbit/s lines the
  download read about 34% and 17% low. Its acknowledgements fill the upload,
  which slows it down.
- **Uploads on fast lines with loss or a long delay.** TCP speeds up slowly over
  a long delay and backs off at every loss. Downloads on the same known lines
  read within 1.5%.

  | Line                                | Upload reads   |
  | ----------------------------------- | -------------- |
  | 200 Mbit/s, 40 ms delay, 0.5% loss  | 43% to 45% low |
  | 300 Mbit/s, 200 ms delay, 0.1% loss | 20% to 29% low |
  | 500 Mbit/s, 300 ms delay, no loss   | 21% to 35% low |
  | 50 Mbit/s, 600 ms delay, no loss    | 59% to 64% low |

- **The slowest uploads.** 9 of 48 known readings under 1 Mbit/s had no value.

[Known limits](core.md#known-limits) has the details.

## How it is measured

The rig is called Meteor Bench, and these results are from version 0.1.0. One
machine runs the server, headless Chromium and a link between them with a set
speed, delay, loss and queue. The real speed is 95.5% of the link's rate, which
leaves packet headers out. On a changing line it is the average over the whole
cycle.

The rig's code isn't public. Its guide covers setting up a machine and running it.

There are two sets of lines:

| Set               | Question                     | When             |
| ----------------- | ---------------------------- | ---------------- |
| `known`, 60 lines | Did a change break anything? | Any time         |
| `blind`, 32 lines | How accurate is Comet?       | Once per release |

Comet was tuned with the known lines in view, so they say nothing about its
accuracy. There it passes 300 of 360 (83%). The blind lines were fixed before any
version ran on them. 0.8.1 and an earlier build of this version ran on them a day
before. The changes since then came from code review, not from those results. The
next release gets new blind lines.

## What this doesn't cover

- Real phones, real Safari and real cellular or satellite links
- HTTPS and HTTP/2, which can read differently on lossy lines
- Servers other than NetPulse, which counts Comet's traffic over HTTP/1.1. Without
  server counts, expect worse results on long or lossy lines.
- Speed tests you can't host yourself, such as Speedtest.net, fast.com and
  speed.cloudflare.com. Cloudflare's client ran against a small local server.

Every test ran with its default settings, on Linux servers with NetPulse's network
settings, including BBR. Those may suit some better than others. NDT7 and
Cloudflare's client use one connection at a time by design, which limits them on
long and lossy lines.

Versions: [LibreSpeed](https://github.com/librespeed/speedtest-go/tree/7d69953f8713ac103f7cd9eea4a67a905b3c3bd6),
[OpenSpeedTest](https://github.com/openspeedtest/Speed-Test/tree/f4263546f50694a154fdd27a03000390949068df),
[Cloudflare speedtest](https://github.com/cloudflare/speedtest/tree/564a2c113a0e2c014dc6377c13375524c252c3ee),
[NDT7 server](https://github.com/m-lab/ndt-server/tree/b0588be22c01ff09d8d22f0651dce12228c12894) and
[client](https://github.com/m-lab/ndt7-js/tree/1b6da4cd7743fba0b3bbff5d78815abcc95c87d1),
[BitGauge](https://github.com/leinardi/bitgauge/releases/tag/v0.2.0).
