import { writeFileSync } from "node:fs";
import { runScenario, type scenarioConfig } from "../runScenario.js";

type base = Omit<scenarioConfig, "name" | "backoff">;

const scenarios: Record<string, base> = {
    small: { jobs: 50, outageMs: 3000, attempts: 5, concurrency: 5, baseDelayMs: 1000, capacityPerSec: 30 },
    crowd: { jobs: 300, outageMs: 3000, attempts: 5, concurrency: 30, baseDelayMs: 1000, capacityPerSec: 60 }
}

function makeConfig(base: base): scenarioConfig[] {
    const half = Math.ceil(base.concurrency / 2);
    return [
        { ...base, name: "none", backoff: "none" },
        { ...base, name: "fixed 1s", backoff: "fixed" },
        { ...base, name: "exponential", backoff: "exponential" },
        { ...base, name: "exponential, half conc", backoff: "exponential", concurrency: half },
        { ...base, name: "exp + full jitter", backoff: "exponentialJitter" },
        { ...base, name: "exp + equal jitter", backoff: "exponentialEqualJitter" },
        { ...base, name: "exp + equal jitter, half conc", backoff: "exponentialEqualJitter", concurrency: half },
    ];
};

const Runs = 10;
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;

function averageTimelines(timelines: number[][]): number[] {
    if (timelines.length === 0) return [];
    const maxLen = Math.max(...timelines.map((t) => t.length));
    const result: number[] = [];

    for (let i = 0; i < maxLen; i++) {
        let sum = 0;
        for (const t of timelines) {
            sum += t[i] ?? 0;
        }
        result.push(+(sum / timelines.length).toFixed(1));
    }

    return result;
}

async function runMany(scenarioName: string, cfg: scenarioConfig) {
    const results: Awaited<ReturnType<typeof runScenario>>[] = [];
    for (let i = 0; i < Runs; i++) {
        results.push(await runScenario(cfg));
    }

    const timedOutRuns = results.filter((r) => r.timedOut).length;
    if (timedOutRuns > 0) {
        console.warn(
            `Warning: scenario="${scenarioName}" config="${cfg.name}" timed out in ${timedOutRuns}/${Runs} runs (results incomplete)`
        );
    }

    const recoveries = results
        .map((r) => r.recoveryMs)
        .filter((x): x is number => x !== null);


    return {
        config: cfg.name,
        amplificationMean: +mean(results.map((r) => r.amplification)).toFixed(2),
        peakCallsMean: +mean(results.map((r) => r.peakCallsPerSec)).toFixed(1),
        recoveryMsMean: recoveries.length ? Math.round(mean(recoveries)) : "n/a",
        finishedRuns: Runs - timedOutRuns,
        timedOutRuns,
        jobsLostMean: +mean(results.map((r) => r.jobsLost)).toFixed(1),
        timelineMean: averageTimelines(results.map((r) => r.timeline)),
    };


}

type Row = Awaited<ReturnType<typeof runMany>>;

// ranking rule: skip timed-out configs, then fewest lost jobs, then fewest calls, then fastest recovery
function pickBest(rows: Row[]): Row | null {
    const valid = rows.filter((r) => r.timedOutRuns === 0);
    if (valid.length === 0) return null;

    const rec = (r: Row) =>
        typeof r.recoveryMsMean === "number" ? r.recoveryMsMean : Number.MAX_SAFE_INTEGER;
    const sorted = [...valid].sort(
        (a, b) =>
            a.jobsLostMean - b.jobsLostMean ||
            a.amplificationMean - b.amplificationMean ||
            rec(a) - rec(b)
    );
    return sorted[0]!;
}


async function main() {
    const output: Record<string, unknown> = {};

    for (const [name, base] of Object.entries(scenarios)) {
        console.log(`\n=== scenario: ${name} ===`);
        const rows: Row[] = [];
        for (const cfg of makeConfig(base)) {
            console.log(`running ${Runs}x: ${cfg.name}`);
            rows.push(await runMany(name, cfg));
        }

        // print the table without the long timeline arrays
        console.table(rows.map(({ timelineMean: _t, ...rest }) => rest));

        const best = pickBest(rows)?.config ?? "none (all timed out)";
        console.log(
            `Best (fewest lost jobs, then fewest calls, then fastest recovery): ${best}`
        );

        output[name] = {
            settings: {
                jobs: base.jobs,
                concurrency: base.concurrency,
                attempts: base.attempts,
                outageMs: base.outageMs,
                outageEndSec: base.outageMs / 1000,
                baseDelayMs: base.baseDelayMs,
                capacityPerSec: base.capacityPerSec,
            },
            runsPerConfig: Runs,
            best,
            configs: rows, // each row includes timelineMean
        };
    }

    writeFileSync(
        "results.json",
        JSON.stringify({ generatedAt: new Date().toISOString(), scenarios: output }, null, 2)
    );
    console.log("saved results.json");
}

main();