#!/usr/bin/env node
/*
 * run_mc.js -- Monte Carlo experiments for the paper.
 *   node run_mc.js [campaigns=20000] [sensitivityCampaigns=5000]
 * Reads ../data/systems.json, writes results.json next to this file.
 */
'use strict';
const fs = require('fs'), path = require('path');
const M = require('./model.js');

const NC = +process.argv[2] || 20000;
const NS = +process.argv[3] || 5000;
const SEED = 20261110;
const all = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/systems.json'), 'utf8'));
const systems = all.filter(s => s.scope === 1);
const P0 = Object.assign({}, M.DEFAULTS);
const SC = M.SCENARIOS;
const clone = (o) => JSON.parse(JSON.stringify(o));

function quant(sorted, p) { const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo); }
function summarize(arr) {
  const s = Float64Array.from(arr).sort(); let sum = 0, sq = 0; for (const v of s) sum += v;
  const mean = sum / s.length; for (const v of s) sq += (v - mean) * (v - mean);
  return { mean, sd: Math.sqrt(sq / Math.max(1, s.length - 1)), p05: quant(s, .05), p25: quant(s, .25), p50: quant(s, .5), p75: quant(s, .75), p90: quant(s, .90), p95: quant(s, .95), p99: quant(s, .99), max: s[s.length - 1] };
}

// ---------- A. campaign Monte Carlo ----------
function campaignMC(P, n, scen) {
  scen = scen || SC;
  const keys = ['targeted', 'blocked', 'hit', 'stop', 'ploss', 'popBwn', 'personDaysBwn', 'personHoursOut', 'utility', 'customer', 'total',
    'cLabor', 'cIr', 'cRec', 'cBwnUtil', 'cCustOut', 'cCustBwn'];
  const store = scen.map(() => { const o = {}; for (const k of keys) o[k] = new Float64Array(n); return o; });
  for (let c = 0; c < n; c++) {
    const { res } = M.runCampaign(systems, SEED, c, P, { scenarios: scen });
    for (let s = 0; s < scen.length; s++) for (const k of keys) store[s][k][c] = res[s][k];
  }
  return scen.map((sc, s) => {
    const o = { id: sc.id, name: sc.name };
    for (const k of keys) o[k] = summarize(store[s][k]);
    let any = 0; for (let c = 0; c < n; c++) if (store[s].ploss[c] > 0) any++;
    o.pAnyPloss = any / n;
    o._total = store[s].total;        // kept for exceedance curves; stripped before writing
    return o;
  });
}
function exceedance(arr, thresholds) {
  const s = Float64Array.from(arr).sort(); const n = s.length;
  return thresholds.map(t => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (s[m] > t) hi = m; else lo = m + 1; } return (n - lo) / n; });
}

console.error(`systems in scope: ${systems.length}; campaigns: ${NC}`);
const t0 = Date.now();
const base = campaignMC(P0, NC);
const thresholds = []; for (let e = 4; e <= 8.01; e += 0.05) thresholds.push(Math.pow(10, e));
const ccdf = { thresholds, curves: {} };
for (const b of base) ccdf.curves[b.id] = exceedance(b._total, thresholds);
console.error(`A done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

// ---------- B. program cost, break-even, benefit-cost ----------
const cost = {}; for (const sc of SC) cost[sc.id] = M.programCost(systems, sc, P0);
const L0 = base[0].total.mean;
const economics = SC.slice(1).map(sc => {
  const b = base.find(x => x.id === sc.id), avoided = L0 - b.total.mean, c = cost[sc.id];
  return { id: sc.id, name: sc.name, capital: c.capital, recurring: c.recurring, annual: c.annual,
    avoidedPerCampaign: avoided, breakEvenAnnualProb: c.annual / avoided,
    bcr: [0.02, 0.05, 0.1, 0.2, 0.33].map(p => ({ p, bcr: p * avoided / c.annual })) };
});

// Targeted deployment: Phase 0 everywhere (it includes the inventory that reveals
// exposure); Phases 1-2 only at the share x of telemetry-equipped systems found exposed.
const cS1 = cost.S1.annual, cP1 = cost.S2.annual - cost.S1.annual, cP2 = cost.S3.annual - cost.S2.annual;
const avoided = id => L0 - base.find(x => x.id === id).total.mean;
const targeted = [0.15, 0.3, 0.5, 1.0].map(x => ({ exposedShare: x,
  S2: { annual: cS1 + x * cP1, breakEven: (cS1 + x * cP1) / avoided('S2') },
  S3: { annual: cS1 + x * (cP1 + cP2), breakEven: (cS1 + x * (cP1 + cP2)) / avoided('S3') } }));
// incremental view: what each added phase buys
// Discount-rate sensitivity: FEMA used 3.1% in 2024 and returned to 7% in April 2025.
const discountAlt = [0.031, 0.07].map(r => { const P = Object.assign({}, P0, { discountRate: r });
  return { rate: r, rows: SC.slice(1).map(sc => { const c = M.programCost(systems, sc, P); return { id: sc.id, annual: c.annual, breakEven: c.annual / avoided(sc.id) }; }) }; });
const incremental = [
  { step: 'Phase 0', annual: cS1, avoided: avoided('S1') },
  { step: 'add Phase 1', annual: cP1, avoided: avoided('S2') - avoided('S1') },
  { step: 'add Phase 2', annual: cP2, avoided: avoided('S3') - avoided('S2') } ].map(o => Object.assign(o, { breakEven: o.annual / o.avoided }));
// statewide context: expected lockouts if the reference campaign's rates applied to all of Texas
// National context: Minnesota's hit rate against the national one. About 36 of 969 active Minnesota
// community water systems were affected, against more than 100 of roughly 50,000 nationally.
const national = { mnShare: 36 / 969, usSystems: 50000, usHitLow: 100, usHitHigh: 200 };
national.intensityLow = (national.usHitLow / national.usSystems) / national.mnShare;
national.intensityHigh = (national.usHitHigh / national.usSystems) / national.mnShare;
const txCounts = [1986, 1594, 758, 332, 43, 44];
const txExpectedHits = txCounts.reduce((a, n, k) => a + n * P0.pScada[k], 0) * M.hitRatePerScada(P0);

// Reporting classes. The one system above 50,000 people is merged into the class below it so
// that no reported row describes a single identifiable utility. The model still uses five classes.
const REPORT = [{ label: '25-500', ks: [0] }, { label: '501-3,300', ks: [1] }, { label: '3,301-10,000', ks: [2] }, { label: '10,001-100,000', ks: [3, 4] }];

// ---------- C. per-hit (conditional) analysis by size class ----------
function conditional(P, draws) {
  const out = [];
  for (let k = 0; k < REPORT.length; k++) {
    const group = systems.filter(s => REPORT[k].ks.includes(s.k)); if (!group.length) continue;
    const acc = SC.map(() => ({ n: 0, blocked: 0, hit: 0, stop: 0, ploss: 0, total: 0, utility: 0, customer: 0, tot: [], det: [], deadline: [], outage: [] }));
    let annual = SC.map(() => 0);
    for (const sys of group) {
      for (let s = 0; s < SC.length; s++) annual[s] += M.annualCost(sys, SC[s], P).annual;
      for (let d = 0; d < draws; d++) {
        const epi = M.drawEpistemic(SEED + 7, d, P, false);
        const f = M.drawFate(sys, SEED + 7, d, P, epi, true);
        for (let s = 0; s < SC.length; s++) {
          const o = M.evaluate(sys, f, SC[s], P, epi), a = acc[s];
          a.n++; if (o.blocked) a.blocked++; if (o.hit) a.hit++; if (o.stop) a.stop++; if (o.ploss) a.ploss++;
          a.total += o.total; a.utility += o.utility; a.customer += o.customer;
          if (s === 0 || s === 3) { a.tot.push(o.total); if (o.hit) a.det.push(o.tDetect - o.tAttack); if (o.ploss) a.outage.push(o.outageH); }
        }
      }
    }
    const row = { k, label: REPORT[k].label, nSystems: group.length, scen: {} };
    for (let s = 0; s < SC.length; s++) {
      const a = acc[s];
      row.scen[SC[s].id] = { pBlocked: a.blocked / a.n, pHit: a.hit / a.n, pStopGivenTarget: a.stop / a.n, pPlossGivenTarget: a.ploss / a.n,
        pPlossGivenHit: a.hit ? a.ploss / a.hit : 0, meanTotal: a.total / a.n, meanUtility: a.utility / a.n, meanCustomer: a.customer / a.n,
        annualCostPerSystem: annual[s] / group.length,
        total: a.tot.length ? summarize(a.tot) : null, detectH: a.det.length ? summarize(a.det) : null, outageH: a.outage.length ? summarize(a.outage) : null };
    }
    // break-even annual probability of being targeted, per telemetry-equipped system
    row.breakEven = {};
    for (let s = 1; s < SC.length; s++) {
      const avoided = row.scen.S0.meanTotal - row.scen[SC[s].id].meanTotal;
      row.breakEven[SC[s].id] = row.scen[SC[s].id].annualCostPerSystem / avoided;
    }
    out.push(row);
  }
  return out;
}
const cond = conditional(P0, 3000);
console.error(`C done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

// ---------- D. buffer statistics (time to pressure loss if nobody intervenes) ----------
function bufferStats(P) {
  const out = [];
  for (let k = 0; k < REPORT.length; k++) {
    const group = systems.filter(s => REPORT[k].ks.includes(s.k)); if (!group.length) continue;
    const hrs = [];
    for (const sys of group) for (let d = 0; d < 400; d++) {
      const epi = M.drawEpistemic(SEED + 11, d, P, true); epi.pStop = 1;       // force a supply stop
      const f = M.drawFate(sys, SEED + 11, d, P, epi, true);
      const Pn = Object.assign({}, P, { tmBaseMed: 1e6, visitHour: 1e6, pAlarm: [0, 0, 0, 0, 0, 0], complaintLagH: 1e6 });
      const o = M.evaluate(sys, f, SC[0], Pn, epi);
      hrs.push(o.ploss ? o.tPloss - o.tAttack : 24 * 14);
    }
    const s = summarize(hrs);
    out.push({ k, label: REPORT[k].label, p10: quant(Float64Array.from(hrs).sort(), .10), p25: s.p25, p50: s.p50, p75: s.p75, p90: s.p90,
      shareUnder6h: hrs.filter(h => h < 6).length / hrs.length, shareUnder12h: hrs.filter(h => h < 12).length / hrs.length, shareUnder24h: hrs.filter(h => h < 24).length / hrs.length });
  }
  return out;
}
const buffers = bufferStats(P0);

// ---------- E. one-at-a-time sensitivity ----------
const betaAB = (mean, n) => [mean * n, (1 - mean) * n];
const scale = (arr, f) => arr.map(v => Math.min(1, v * f));
const sens = [
  ['Minnesota systems hit, H', p => { p.mnSystemsHit = 31; }, p => { p.mnSystemsHit = 45; }, '31', '45'],
  ['Telemetry share by size', p => { p.pScada = [0.035, 0.17, 0.57, 0.66, 0.85, 0.87]; }, p => { p.pScada = [0.15, 0.50, 0.80, 0.90, 0.95, 0.98]; }, '2000 survey', 'high'],
  ['P(supply stops | lockout)', p => { [p.pStopA, p.pStopB] = betaAB(0.05, 20); }, p => { [p.pStopA, p.pStopB] = betaAB(0.30, 20); }, '0.05', '0.30'],
  ['Share of sites locked', p => { [p.fracSitesA, p.fracSitesB] = betaAB(0.2, 5); }, p => { [p.fracSitesA, p.fracSitesB] = betaAB(0.6, 5); }, '0.2', '0.6'],
  ['Working after-hours alarm', p => { p.pAlarm = scale(p.pAlarm, 1.5); }, p => { p.pAlarm = scale(p.pAlarm, 0.5); }, 'x1.5', 'x0.5'],
  ['Time to manual supply (median)', p => { p.tmBaseMed = 1.5; }, p => { p.tmBaseMed = 5; }, '1.5 h', '5 h'],
  ['Time to restore automation (median)', p => { p.taBaseMedD = 2; }, p => { p.taBaseMedD = 14; }, '2 d', '14 d'],
  ['Ground storage usable', p => { p.pGroundUsable = 0.8; }, p => { p.pGroundUsable = 0.2; }, '0.8', '0.2'],
  ['Tank level at onset', p => { p.levelMin = 0.7; p.levelMax = 0.95; }, p => { p.levelMin = 0.3; p.levelMax = 0.7; }, '70-95%', '30-70%'],
  ['Season (demand factor)', p => { p.seasonMin = 0.8; p.seasonCap = 1.0; }, p => { p.seasonMin = 1.5; p.seasonCap = 2.2; }, 'winter', 'peak'],
  ['Boil-water notice length (median)', p => { p.bwnMedD = 1.5; }, p => { p.bwnMedD = 5.0; }, '1.5 d', '5 d'],
  ['Value of lost service (FEMA)', p => { p.femaWaterPerCapDay = 69; }, p => { p.femaWaterPerCapDay = 207; }, '$69', '$207'],
  ['Customer cost under notice', p => { p.bwnCustMin = 1; p.bwnCustMode = 3; p.bwnCustMax = 9; }, p => { p.bwnCustMin = 9; p.bwnCustMode = 20; p.bwnCustMax = 40; }, '$3', '$20'],
  ['Investigation and legal cost', p => { p.irMed = p.irMed.map(v => v * 0.5); }, p => { p.irMed = p.irMed.map(v => v * 2); }, 'x0.5', 'x2'],
  ['Controller rebuild cost per site', p => { p.recNoBackupMed = 5000; }, p => { p.recNoBackupMed = 20000; }, '$5k', '$20k'],
  ['Manual-operation labor', p => { p.hoursPerSiteDay = 1.5; }, p => { p.hoursPerSiteDay = 6; }, '1.5 h', '6 h'],
  ['Phase 0 effectiveness', p => { [p.e0A, p.e0B] = betaAB(0.9, 10); }, p => { [p.e0A, p.e0B] = betaAB(0.5, 10); }, '0.9', '0.5'],
  ['Phase 1 effectiveness', p => { [p.e1A, p.e1B] = betaAB(0.99, 20); }, p => { [p.e1A, p.e1B] = betaAB(0.85, 20); }, '0.99', '0.85'],
  ['Phase 1 install effort per site', p => { p.p1InstallHours = 3; }, p => { p.p1InstallHours = 16; }, '3 h', '16 h'],
  ['Integrator rate', p => { p.integratorRate = 165; }, p => { p.integratorRate = 275; }, '$165', '$275']
];
function point(P, n) {
  const b = campaignMC(P, n, [SC[0], SC[1], SC[2], SC[3]]);
  const c = [1, 2, 3].map(i => M.programCost(systems, SC[i], P).annual);
  const L = b.map(x => x.total.mean), avoided = L[0] - L[3];
  return { L0: L[0], L1: L[1], L2: L[2], L3: L[3], avoided, cost3: c[2], breakEven: c[2] / avoided, pAny0: b[0].pAnyPloss,
    hit0: b[0].hit.mean, cost1: c[0], cost2: c[1], breakEven1: c[0] / (L[0] - L[1]), breakEven2: c[1] / (L[0] - L[2]) };
}
const sensBase = point(P0, NS);
const sensitivity = sens.map(([name, lo, hi, loLab, hiLab]) => {
  const a = clone(P0), b = clone(P0); lo(a); hi(b);
  return { name, loLab, hiLab, lo: point(a, NS), hi: point(b, NS) };
});
console.error(`E done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

// ---------- F. adoption and intensity sweeps ----------
const adoption = [0, 0.25, 0.5, 0.75, 1].map(a => {
  const P = clone(P0); P.adoption = a; const pt = point(P, NS);
  return { adoption: a, L3: pt.L3, cost3: pt.cost3, avoided: pt.avoided };
});
const intensity = [0.05, 0.1, 0.25, 0.5, 1, 2, 4].map(m => { const P = clone(P0); P.intensity = m; const pt = point(P, NS); return Object.assign({ intensity: m }, pt); });

// ---------- G. plausibility checks ----------
// (1) share of hit systems that lose pressure, do-nothing, weighted as a campaign would hit them
const chk = campaignMC(P0, NS, [SC[0]])[0];
const pPlossPerHit = chk.ploss.mean / chk.hit.mean;
// (2) Braham-like replay: about 1,700 people, tower holding about two days of average use, no alarm
const braham = { idx: 99999, id: 'BRAHAM-LIKE', pop: 1700, conn: 700, k: 1, adu: 0.17, mdd: 0.30, stot: 0.34, sel: 0.34, ptank: 0, nsrc: 2 };
let bp = 0, bn = 0; const bdead = [];
for (let d = 0; d < 20000; d++) {
  const epi = M.drawEpistemic(SEED + 13, d, P0, true); epi.pStop = 1;
  const Pn = Object.assign({}, P0, { pAlarm: [0, 0, 0, 0, 0, 0] });
  const f = M.drawFate(braham, SEED + 13, d, Pn, epi, true);
  const o = M.evaluate(braham, f, SC[0], Pn, epi); bn++; if (o.ploss) bp++;
  const Pinf = Object.assign({}, Pn, { tmBaseMed: 1e6, visitHour: 1e6, complaintLagH: 1e6 });
  const o2 = M.evaluate(braham, f, SC[0], Pinf, epi); bdead.push(o2.ploss ? o2.tPloss - o2.tAttack : 24 * 14);
}
const checks = { pPlossPerHit, observedPlossPerHit: '1 of 18 utilities with a described outcome (Clayton County, GA)',
  brahamLike: { pPressureLoss: bp / bn, hoursToPressureLoss: summarize(bdead) } };

// ---------- H. one illustrative campaign for the static map ----------
let pick = null;
for (let c = 0; c < 400 && !pick; c++) {
  const r = M.runCampaign(systems, SEED, c, P0, { detail: true, fixedEpistemic: true });
  const s0 = r.res[0], s3 = r.res[3];
  if (s0.hit >= Math.round(base[0].hit.mean) && s0.hit <= Math.round(base[0].hit.mean) + 2 && s0.ploss >= 1 && s3.hit <= 2) pick = { campaign: c, r };
}
const example = pick ? { campaign: pick.campaign, S0: pick.r.res[0].detail, S3: pick.r.res[3].detail,
  totals: { S0: { hit: pick.r.res[0].hit, ploss: pick.r.res[0].ploss, total: pick.r.res[0].total, popBwn: pick.r.res[0].popBwn },
            S3: { hit: pick.r.res[3].hit, ploss: pick.r.res[3].ploss, total: pick.r.res[3].total, popBwn: pick.r.res[3].popBwn, blocked: pick.r.res[3].blocked } } } : null;

// ---------- write ----------
for (const b of base) delete b._total;
const mnDen = P0.mnClassCounts.reduce((a, n, k) => a + n * P0.pScada[k], 0);
const expectedScada = systems.reduce((a, s) => a + P0.pScada[s.k], 0);
const results = { meta: { seed: SEED, campaigns: NC, sensitivityCampaigns: NS, systems: systems.length,
    population: systems.reduce((a, s) => a + s.pop, 0), q: M.hitRatePerScada(P0), mnTelemetryEquipped: mnDen,
    expectedTelemetryEquipped: expectedScada, expectedTargets: expectedScada * M.hitRatePerScada(P0), generated: new Date().toISOString() },
  params: P0, base, ccdf, cost, economics, targeted, incremental, discountAlt, txExpectedHits, national, conditional: cond, buffers, sensBase, sensitivity, adoption, intensity, checks, example };
fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(results));
console.error(`all done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

// console digest
const $ = v => '$' + Math.round(v).toLocaleString('en-US');
console.log(`q (hit rate per telemetry-equipped system) = ${results.meta.q.toFixed(4)}; expected targets per campaign = ${results.meta.expectedTargets.toFixed(2)}`);
for (const b of base) console.log(`${b.id} ${b.name.padEnd(24)} hit ${b.hit.mean.toFixed(2)}  ploss ${b.ploss.mean.toFixed(3)}  P(any ploss) ${b.pAnyPloss.toFixed(3)}  people under notice ${Math.round(b.popBwn.mean)}  total mean ${$(b.total.mean)} p50 ${$(b.total.p50)} p95 ${$(b.total.p95)} p99 ${$(b.total.p99)}  utility ${$(b.utility.mean)} customer ${$(b.customer.mean)}`);
for (const e of economics) console.log(`${e.id}: capital ${$(e.capital)} recurring ${$(e.recurring)}/yr annual ${$(e.annual)}  avoided/campaign ${$(e.avoidedPerCampaign)}  break-even p = ${e.breakEvenAnnualProb.toFixed(4)}  BCR@0.1 = ${e.bcr[2].bcr.toFixed(2)}`);
for (const c of cond) console.log(`${c.label.padEnd(15)} n=${c.nSystems}  S0: P(ploss|target) ${c.scen.S0.pPlossGivenTarget.toFixed(3)} mean ${$(c.scen.S0.meanTotal)} (util ${$(c.scen.S0.meanUtility)})  S3: mean ${$(c.scen.S3.meanTotal)} cost/yr ${$(c.scen.S3.annualCostPerSystem)}  break-even S1 ${c.breakEven.S1.toFixed(4)} S2 ${c.breakEven.S2.toFixed(4)} S3 ${c.breakEven.S3.toFixed(4)} S4 ${c.breakEven.S4.toFixed(4)}`);
for (const b of buffers) console.log(`buffer ${b.label.padEnd(15)} p10 ${b.p10.toFixed(1)} p25 ${b.p25.toFixed(1)} p50 ${b.p50.toFixed(1)} p75 ${b.p75.toFixed(1)} h; <6h ${b.shareUnder6h.toFixed(2)} <12h ${b.shareUnder12h.toFixed(2)} <24h ${b.shareUnder24h.toFixed(2)}`);
for (const x of targeted) console.log(`targeted x=${x.exposedShare}: S2 ${$(x.S2.annual)}/yr p*=${x.S2.breakEven.toFixed(3)}  S3 ${$(x.S3.annual)}/yr p*=${x.S3.breakEven.toFixed(3)}`);
for (const i of incremental) console.log(`incremental ${i.step}: ${$(i.annual)}/yr buys ${$(i.avoided)} per campaign -> p*=${i.breakEven.toFixed(3)}`);
console.log('Texas statewide expected lockouts at reference rates:', txExpectedHits.toFixed(0));
const b0 = base[0]; console.log('S0 components:', ['cLabor','cIr','cRec','cBwnUtil','cCustOut','cCustBwn'].map(k => k + ' ' + $(b0[k].mean)).join('  '));
console.log('adoption', adoption.map(a => `${a.adoption}:${$(a.L3)}`).join(' '), ' intensity', intensity.map(i => `${i.intensity}x:${$(i.L0)}/${$(i.L3)} pAny ${i.pAny0.toFixed(2)}`).join(' '));
console.log('checks', JSON.stringify(checks));
console.log('example', example ? JSON.stringify(example.totals) : 'none');
