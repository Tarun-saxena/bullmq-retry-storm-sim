export type callEvent = { at: number; ok: boolean };

export class Recorder {
    readonly startedAt = Date.now();
    calls: callEvent[] = [];
    recoveredAt?: number;
    lastJobDoneAt?: number;
    jobsLost = 0;

    now() {
        return Date.now() - this.startedAt;
    }

    recordCall(ok: boolean) {
        this.calls.push({ at: this.now(), ok });
    }

}

export function buildTimeline(rec: Recorder): number[] {
    if (rec.calls.length === 0) return [];

    const lastAt = rec.calls[rec.calls.length - 1]!.at;
    const lastIndex = Math.floor(lastAt / 1000);
    const timeline = new Array<number>(lastIndex + 1).fill(0);

    for (const c of rec.calls) {
        const idx = Math.floor(c.at / 1000);
        timeline[idx]!++;
    }

    return timeline;
}

export function summarize(rec: Recorder, totalJobs: number) {
    const totalCalls = rec.calls.length;
    const failedCalls = rec.calls.filter(c => !c.ok).length;

    let peakCallsPerSec = 0;
    for (let i = 0; i < rec.calls.length; i++) {
        const windowStart = rec.calls[i]!.at;
        const windowEnd = windowStart + 1000;
        let n = 0;
        for (let j = i; j < rec.calls.length && rec.calls[j]!.at < windowEnd; j++) {
            n++;
        }

        peakCallsPerSec = Math.max(peakCallsPerSec, n);

    };

    const recoveryMs = rec.recoveredAt !== undefined && rec.lastJobDoneAt !== undefined ? rec.lastJobDoneAt - rec.recoveredAt : null;

    return {
        jobs: totalJobs,
        totalCalls,
        failedCalls,
        amplification: +(totalCalls / totalJobs).toFixed(2),
        peakCallsPerSec,
        recoveryMs,
        jobsLost: rec.jobsLost,
        timeline: buildTimeline(rec),
    };



}