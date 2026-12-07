# bullmq-retry-storm-sim

**With 300 jobs retrying against a recovering API, equal jitter lost about 54% fewer jobs than plain exponential backoff (55 vs 120 of 300).**

A simulator that replays an API outage against a real BullMQ queue and measures how different retry settings behave: how much extra load they create, how many jobs they lose, and how long recovery takes.

## The problem

When a dependency fails, job queues retry. Naive retries can multiply the load on the failing API and stop it from recovering (a retry storm). Retry settings are usually picked by guesswork, and the difference only shows up during an outage. This tool rehearses that outage and puts numbers on it.

## How it works

Fake API (outage and overloaded modes) -> real BullMQ worker on Redis -> recorder -> metrics summary -> averaged comparison across retry configs.

1. The API is **down** for 3 seconds, so every call fails.
2. It then comes back **fragile**: it can only serve N calls per second and rejects the rest. Rejected calls still count toward that limit, which is what makes synchronized retries harmful.
3. Each retry config processes the same jobs. Every API call is logged with a timestamp, and the log is turned into metrics and a per-second call timeline.
4. Each config is run 10 times and the results are averaged. Everything is saved to `results.json`, and the graphs are drawn from that file.

Only the downstream API is simulated. The queue, Redis, workers and retry behavior are real BullMQ.

## Metrics

| Metric          | Meaning                                                                       |
| --------------- | ----------------------------------------------------------------------------- |
| amplification   | total API calls / number of jobs (1.0 = no retries needed)                    |
| peakCallsPerSec | most calls that landed in any 1-second window                                 |
| recoveryMs      | time from API recovery until the last job finished (`n/a` if no job finished) |
| jobsLost        | jobs that used all attempts and failed permanently                            |

Read `recoveryMs` together with `jobsLost`: lost jobs never finish, so a config that loses jobs can look faster than it is.

## Retry configs compared

- **none**: retry immediately
- **fixed 1s**: always wait 1 second
- **exponential**: 1s, 2s, 4s, 8s
- **exp + full jitter**: random wait between 0 and the exponential delay
- **exp + equal jitter**: half the exponential delay plus a random half
- **half conc** variants: the same backoff with half as many concurrent jobs, as a control for "is it just going slower?"

## Scenarios

- **small**: 50 jobs, 5 concurrent, API capacity 30 calls/s after recovery
- **crowd**: 300 jobs, 30 concurrent, API capacity 60 calls/s after recovery

Both use a 3-second outage and 5 attempts per job. Results are averages of 10 runs.

## Results

### Crowd scenario: calls hitting the API over time

![API calls per second over time](docs/crowd-timeline.svg)

Plain exponential retries in sharp waves, because every job retries at the same moments. Jitter spreads the later retries out. The capacity line only applies after the API recovers at 3s.

### Crowd scenario: jobs lost

![Jobs lost per config](docs/crowd-jobs-lost.svg)

### small (of 50 jobs)

| config                        | amplification | peak calls/s | recovery (ms) | jobs lost |
| ----------------------------- | ------------- | ------------ | ------------- | --------- |
| none                          | 5             | 80.8         | n/a           | 50        |
| fixed 1s                      | 5             | 50           | n/a           | 50        |
| exponential                   | 3.4           | 50           | 5048          | 0         |
| exponential, half conc        | 3.4           | 49.5         | 5416          | 0         |
| exp + full jitter             | 4.29          | 80.8         | 7286          | 0.9       |
| exp + equal jitter            | 3.99          | 65.5         | 5507          | 0         |
| exp + equal jitter, half conc | 3.69          | 49.6         | 4691          | 0         |

### crowd (of 300 jobs)

| config                        | amplification | peak calls/s | recovery (ms) | jobs lost |
| ----------------------------- | ------------- | ------------ | ------------- | --------- |
| none                          | 5             | 371.1        | n/a           | 300       |
| fixed 1s                      | 5             | 300          | n/a           | 300       |
| exponential                   | 4.4           | 300          | 13044         | 120       |
| exponential, half conc        | 4.4           | 244.6        | 13474         | 120       |
| exp + full jitter             | 4.99          | 428.1        | 11397         | 105.8     |
| exp + equal jitter            | 4.8           | 394.2        | 12155         | 55.1      |
| exp + equal jitter, half conc | 4.79          | 246.9        | 12849         | 58        |

## Findings

- Against an API that comes back fragile, **no backoff and fixed 1s backoff lost every job** in both scenarios.
- At small scale, **plain exponential backoff was best** (3.4 calls per job, 0 lost). Jitter added calls and peak load without a benefit.
- At crowd scale, **plain exponential lost 40% of jobs (120 of 300) while equal jitter lost 18% (55 of 300)**, about 54% fewer.
- Halving concurrency did not change plain exponential's result (120 lost both times) and made no real difference for equal jitter (58 vs 55). So the gain came from spreading retries out, not from going slower.
- **Jitter did not lower the peak load.** Peak calls per second rose from 300 (exponential) to 394 (equal jitter) and 428 (full jitter), yet fewer jobs were lost. Jitter's early retries come back sooner, so the first second is busier, but the later waves are spread out.
- **Full jitter helped much less** (105.8 lost, about 12% fewer than plain exponential) and had the highest peak. Waits close to zero likely send retries straight back into an overloaded API, while equal jitter keeps a minimum wait.

## Limitations

- One worker process running many concurrent jobs. Jitter matters most when many independent clients retry, which this does not model.
- The fake API is a simple per-second capacity model, not a real server.
- Averages of 10 runs on one machine. Small differences (like 55 vs 58) are within noise, and the results depend on the chosen capacity and outage length.

## Run it

```
docker compose up -d
cp .env.example .env
npm install
npm run compare
npm run graphs
```

`npm run compare` prints the tables and saves `results.json`. `npm run graphs` reads that file and writes the SVG graphs into `docs/`. On Windows PowerShell, use `Copy-Item .env.example .env` instead of `cp`. Run `npm run typecheck` before experiments to catch mistakes early.

## Project layout

- `src/fakeApi.ts`: API you can break on purpose
- `src/recorder.ts`: call log, metrics summary and per-second timeline
- `src/runScenario.ts`: runs one retry config against one outage
- `src/experiments/compare.ts`: runs all configs, ranks them and saves `results.json`
- `src/experiments/makeGraphs.ts`: draws the graphs from `results.json`
- `results.json`: the saved results behind every number and graph here
- `docs/`: the generated graphs
