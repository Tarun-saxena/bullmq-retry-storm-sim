import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

type CrowdSettings = {
    jobs: number;
    outageEndSec: number;
    capacityPerSec: number;
};

type ConfigRow = {
    config: string;
    jobsLostMean: number;
    amplificationMean: number;
    peakCallsMean: number;
    timelineMean: number[];
};

type ResultsFile = {
    scenarios: {
        crowd: {
            settings: CrowdSettings;
            configs: ConfigRow[];
        };
    };
};

const CONFIG_COLORS: Record<string, string> = {
    "none": "#64748b",
    "fixed 1s": "#94a3b8",
    "exponential": "#dc2626",
    "exponential, half conc": "#ea580c",
    "exp + full jitter": "#7c3aed",
    "exp + equal jitter": "#0d9488",
    "exp + equal jitter, half conc": "#0284c7",
};

function getColor(config: string): string {
    return CONFIG_COLORS[config] ?? "#334155";
}

function escapeXml(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}

function buildTimelineSvg(
    settings: CrowdSettings,
    configs: ConfigRow[]
): string {
    const targetNames = ["exponential", "exp + full jitter", "exp + equal jitter"];
    const series = targetNames.map((name) => {
        const row = configs.find((c) => c.config === name);
        if (!row) throw new Error(`Missing config "${name}" in results.json`);
        return row;
    });

    const maxLen = Math.max(...series.map((s) => s.timelineMean.length));
    const maxSec = Math.max(1, maxLen - 1);
    const rawMaxY = Math.max(
        settings.capacityPerSec,
        ...series.flatMap((s) => s.timelineMean)
    );
    const yMax = Math.ceil(rawMaxY / 100) * 100;

    const width = 960;
    const height = 540;
    const margin = { top: 80, right: 160, bottom: 65, left: 85 };
    const plotW = width - margin.left - margin.right;
    const plotH = height - margin.top - margin.bottom;

    const xOf = (sec: number) => margin.left + (sec / maxSec) * plotW;
    const yOf = (val: number) => margin.top + plotH - (val / yMax) * plotH;

    const parts: string[] = [];
    parts.push(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif">`
    );
    parts.push(`<rect width="${width}" height="${height}" fill="#ffffff" />`);

    // Title
    parts.push(
        `<text x="${width / 2}" y="36" text-anchor="middle" font-size="20" font-weight="700" fill="#0f172a">API calls per second over time (crowd, ${settings.jobs} jobs)</text>`
    );

    // Legend (centered under title)
    const legendStartX = 210;
    const legendY = 60;
    series.forEach((s, idx) => {
        const lx = legendStartX + idx * 200;
        const color = getColor(s.config);
        parts.push(
            `<line x1="${lx}" y1="${legendY - 5}" x2="${lx + 24}" y2="${legendY - 5}" stroke="${color}" stroke-width="3" />`
        );
        parts.push(
            `<circle cx="${lx + 12}" cy="${legendY - 5}" r="3.5" fill="${color}" />`
        );
        parts.push(
            `<text x="${lx + 32}" y="${legendY}" font-size="14" font-weight="600" fill="#1e293b">${escapeXml(s.config)}</text>`
        );
    });

    // Horizontal grid lines & Y ticks
    const ySteps = 5;
    for (let i = 0; i <= ySteps; i++) {
        const val = Math.round((yMax / ySteps) * i);
        const y = yOf(val);
        parts.push(
            `<line x1="${margin.left}" y1="${y.toFixed(1)}" x2="${margin.left + plotW}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" />`
        );
        parts.push(
            `<text x="${margin.left - 12}" y="${(y + 5).toFixed(1)}" text-anchor="end" font-size="14" fill="#475569">${val}</text>`
        );
    }

    // X ticks (every 2 seconds)
    for (let sec = 0; sec <= maxSec; sec += 2) {
        const x = xOf(sec);
        parts.push(
            `<line x1="${x.toFixed(1)}" y1="${margin.top + plotH}" x2="${x.toFixed(1)}" y2="${margin.top + plotH + 6}" stroke="#64748b" stroke-width="1" />`
        );
        parts.push(
            `<text x="${x.toFixed(1)}" y="${margin.top + plotH + 24}" text-anchor="middle" font-size="14" fill="#475569">${sec}s</text>`
        );
    }

    // Axes
    parts.push(
        `<line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${margin.top + plotH}" stroke="#475569" stroke-width="1.5" />`
    );
    parts.push(
        `<line x1="${margin.left}" y1="${margin.top + plotH}" x2="${margin.left + plotW}" y2="${margin.top + plotH}" stroke="#475569" stroke-width="1.5" />`
    );

    // Axis labels
    parts.push(
        `<text x="${margin.left + plotW / 2}" y="${height - 14}" text-anchor="middle" font-size="15" font-weight="600" fill="#1e293b">Second of run</text>`
    );
    parts.push(
        `<text x="24" y="${margin.top + plotH / 2}" text-anchor="middle" font-size="15" font-weight="600" fill="#1e293b" transform="rotate(-90 24 ${margin.top + plotH / 2})">API calls / sec</text>`
    );

    // Vertical marker: outage end
    const outageX = xOf(settings.outageEndSec);
    parts.push(
        `<line x1="${outageX.toFixed(1)}" y1="${margin.top}" x2="${outageX.toFixed(1)}" y2="${margin.top + plotH}" stroke="#475569" stroke-width="1.5" stroke-dasharray="6,4" />`
    );
    parts.push(
        `<text x="${(outageX + 8).toFixed(1)}" y="${margin.top + 20}" font-size="14" font-weight="600" fill="#334155">API recovers (${settings.outageEndSec}s)</text>`
    );

    // Horizontal marker: API capacity (only applies after recovery)
    const capY = yOf(settings.capacityPerSec);
    parts.push(
        `<line x1="${outageX.toFixed(1)}" y1="${capY.toFixed(1)}" x2="${margin.left + plotW}" y2="${capY.toFixed(1)}" stroke="#0f172a" stroke-width="1.5" stroke-dasharray="6,4" />`
    );
    parts.push(
        `<text x="${margin.left + plotW + 10}" y="${(capY + 5).toFixed(1)}" text-anchor="start" font-size="14" font-weight="600" fill="#0f172a">API capacity (${settings.capacityPerSec}/s)</text>`
    );

    // Data lines
    for (const s of series) {
        const color = getColor(s.config);
        const pts: string[] = [];
        for (let sec = 0; sec <= maxSec; sec++) {
            const val = s.timelineMean[sec] ?? 0;
            pts.push(`${xOf(sec).toFixed(1)},${yOf(val).toFixed(1)}`);
        }
        parts.push(
            `<polyline fill="none" stroke="${color}" stroke-width="2.75" stroke-linejoin="round" stroke-linecap="round" points="${pts.join(" ")}" />`
        );
        for (let sec = 0; sec <= maxSec; sec++) {
            const val = s.timelineMean[sec] ?? 0;
            parts.push(
                `<circle cx="${xOf(sec).toFixed(1)}" cy="${yOf(val).toFixed(1)}" r="3" fill="${color}" />`
            );
        }
    }

    parts.push(`</svg>`);
    return parts.join("\n");
}

function buildJobsLostSvg(
    settings: CrowdSettings,
    configs: ConfigRow[]
): string {
    const width = 960;
    const height = 460;
    const margin = { top: 68, right: 85, bottom: 58, left: 265 };
    const plotW = width - margin.left - margin.right;
    const plotH = height - margin.top - margin.bottom;

    const rowHeight = plotH / configs.length;
    const barHeight = Math.min(32, rowHeight * 0.62);
    const maxJobs = settings.jobs;
    const xOf = (val: number) => margin.left + (val / maxJobs) * plotW;

    const parts: string[] = [];
    parts.push(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif">`
    );
    parts.push(`<rect width="${width}" height="${height}" fill="#ffffff" />`);

    // Title
    parts.push(
        `<text x="${width / 2}" y="38" text-anchor="middle" font-size="20" font-weight="700" fill="#0f172a">Jobs lost (of ${settings.jobs})</text>`
    );

    // Vertical grid lines & X ticks
    const xSteps = 5;
    for (let i = 0; i <= xSteps; i++) {
        const val = Math.round((maxJobs / xSteps) * i);
        const x = xOf(val);
        parts.push(
            `<line x1="${x.toFixed(1)}" y1="${margin.top}" x2="${x.toFixed(1)}" y2="${margin.top + plotH}" stroke="#e2e8f0" stroke-width="1" />`
        );
        parts.push(
            `<text x="${x.toFixed(1)}" y="${margin.top + plotH + 22}" text-anchor="middle" font-size="14" fill="#475569">${val}</text>`
        );
    }

    // X axis label
    parts.push(
        `<text x="${margin.left + plotW / 2}" y="${height - 12}" text-anchor="middle" font-size="15" font-weight="600" fill="#1e293b">Jobs lost (mean)</text>`
    );

    // Y axis line
    parts.push(
        `<line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${margin.top + plotH}" stroke="#475569" stroke-width="1.5" />`
    );

    // Bars
    configs.forEach((row, idx) => {
        const centerY = margin.top + idx * rowHeight + rowHeight / 2;
        const barY = centerY - barHeight / 2;
        const barW = Math.max(0, (row.jobsLostMean / maxJobs) * plotW);
        const color = getColor(row.config);

        parts.push(
            `<text x="${margin.left - 12}" y="${(centerY + 5).toFixed(1)}" text-anchor="end" font-size="14" font-weight="500" fill="#1e293b">${escapeXml(row.config)}</text>`
        );
        parts.push(
            `<rect x="${margin.left}" y="${barY.toFixed(1)}" width="${barW.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="4" fill="${color}" />`
        );
        parts.push(
            `<text x="${(margin.left + barW + 8).toFixed(1)}" y="${(centerY + 5).toFixed(1)}" font-size="14" font-weight="700" fill="#0f172a">${row.jobsLostMean}</text>`
        );
    });

    parts.push(`</svg>`);
    return parts.join("\n");
}

function main(): void {
    const raw = readFileSync("results.json", "utf8");
    const data = JSON.parse(raw) as ResultsFile;
    const crowd = data.scenarios.crowd;

    mkdirSync("docs", { recursive: true });

    const timelinePath = resolve("docs/crowd-timeline.svg");
    const jobsLostPath = resolve("docs/crowd-jobs-lost.svg");

    writeFileSync(
        timelinePath,
        buildTimelineSvg(crowd.settings, crowd.configs),
        "utf8"
    );
    writeFileSync(
        jobsLostPath,
        buildJobsLostSvg(crowd.settings, crowd.configs),
        "utf8"
    );

    console.log(`wrote ${timelinePath}`);
    console.log(`wrote ${jobsLostPath}`);
}

main();
