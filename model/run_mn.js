#!/usr/bin/env node
/*
 * run_mn.js -- out-of-region check: the same model, unchanged, applied to Minnesota.
 *   node run_mn.js [campaignsPerReplicate=2000]
 * Reads ../data/mn_systems_r*.json (10 imputed cohorts), writes results_mn.json.
 *
 * What is and is not a test here. The campaign hit rate q was set so that Minnesota's
 * size mix yields about 36 lockouts, so the lockout count is reproduced by construction.
 * Everything downstream of the lockout (supply stops, storage, detection, pressure loss,
 * boil-water notices, cost) was not fitted to Minnesota and can be compared with what
 * Minnesota reported: about 36 systems affected, one water plant offline with a
 * conservation request (Braham), no boil-water notice and no reported loss of pressure.
 */
'use strict';
const fs = require('fs'), path = require('path');
const M = require('./model.js');

const NC = +process.argv[2] || 2000;
const SEED = 20261118;
const P0 = Object.assign({}, M.DEFAULTS);
const SC = M.SCENARIOS;
const dataDir = path.join(__dirname, '../data');
const reps = fs.readdirSync(dataDir).filter(f => /^mn_systems_r\d+\.json$/.test(f)).sort();

function quant(s, p) { const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); }
function summ(arr) { const s = Float64Array.from(arr).sort(); let t = 0; for (const v of s) t += v;
  return { mean: t / s.length, p05: quant(s, .05), p50: quant(s, .5), p95: quant(s, .95) }; }

const keys = ['hit', 'stop', 'ploss', 'popBwn', 'utility', 'customer', 'total'];
const pooled = SC.map(() => { const o = {}; for (const k of keys) o[k] = []; return o; });
const perRep = [];
const detectH = [], bufH = [];
let hitsByClass = [0, 0, 0, 0, 0, 0], hitTotal = 0;
const costs = {};

reps.forEach((file, r) => {
  const all = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
  const systems = all.filter(s => s.scope === 1);
  // Variant TOWER=1: Minnesota municipal systems (owner type L) above 500 people are given at least
  // one day of average use as elevated storage, a reading of the Ten States Standards that
  // Minnesota applies; Texas small systems often rely on pressure tanks instead.
  if (process.env.TOWER === '1') for (const s of systems) if (s.own === 'L' && s.pop > 500 && s.sel < s.adu) { s.sel = s.adu; s.stot = Math.max(s.stot, s.adu); }
  const byIdx = {}; for (const s of systems) byIdx[s.idx] = s;
  const repSum = SC.map(() => ({ total: 0, ploss: 0, any: 0 }));
  for (let c = 0; c < NC; c++) {
    const { res } = M.runCampaign(systems, SEED + r, c, P0, { detail: true });
    res.forEach((x, s) => { for (const k of keys) pooled[s][k].push(x[k]); repSum[s].total += x.total; repSum[s].ploss += x.ploss; if (x.ploss > 0) repSum[s].any++; });
    for (const d of res[0].detail) {
      if (!d.o.hit) continue;
      hitsByClass[d.k]++; hitTotal++;
      detectH.push(d.o.tDetect - d.o.tAttack);
      if (d.o.stop) bufH.push((d.o.ploss ? d.o.tPloss : d.o.tAttack + 24 * 14) - d.o.tAttack);
    }
  }
  if (r === 0) for (const sc of SC) costs[sc.id] = M.programCost(systems, sc, P0);
  perRep.push(repSum.map((x, s) => ({ id: SC[s].id, meanTotal: x.total / NC, meanPloss: x.ploss / NC, pAnyPloss: x.any / NC })));
});

const N = pooled[0].total.length;
const base = SC.map((sc, s) => {
  const o = { id: sc.id };
  for (const k of keys) o[k] = summ(pooled[s][k]);
  let zero = 0; for (const v of pooled[s].ploss) if (v === 0) zero++;
  o.pNoPloss = zero / N;
  o.pAnyPloss = 1 - o.pNoPloss;
  return o;
});
const L0 = base[0].total.mean;
const economics = SC.slice(1).map(sc => { const b = base.find(x => x.id === sc.id), av = L0 - b.total.mean, c = costs[sc.id];
  return { id: sc.id, capital: c.capital, annual: c.annual, avoided: av, breakEven: c.annual / av }; });
const repRange = SC.map((sc, s) => { const v = perRep.map(p => p[s]);
  return { id: sc.id, meanTotal: [Math.min(...v.map(x => x.meanTotal)), Math.max(...v.map(x => x.meanTotal))],
    pAnyPloss: [Math.min(...v.map(x => x.pAnyPloss)), Math.max(...v.map(x => x.pAnyPloss))] }; });
let stopNoPloss = 0; for (const h of bufH) if (h >= 24 * 14) stopNoPloss++;
const out = {
  meta: { variant: process.env.TOWER === '1' ? 'municipal systems above 500 people given at least one day of elevated storage' : 'base', generated: new Date().toISOString(), seed: SEED, replicates: reps.length, campaignsPerReplicate: NC, campaigns: N,
    note: 'Minnesota cohort with Texas hydraulic profiles transferred by size class; same model and parameters as the Texas run.' },
  base, economics, repRange,
  hitShareByClass: hitsByClass.map(x => x / hitTotal),
  detectHours: summ(detectH),
  stopsWithoutPressureLoss: bufH.length ? stopNoPloss / bufH.length : null,
  observed: { affected: 36, supplyInterruptions: 1, boilWaterNotices: 0, pressureLosses: 0,
    sources: 'NYT Jul 30 2026 (MNIT CISO, about 36); The Hacker News Jul 2026 and CBS Minnesota Jul 28 2026 (Braham offline, conservation request); MNIT: no requests to change drinking water usage' }
};
fs.writeFileSync(path.join(__dirname, process.env.TOWER === '1' ? 'results_mn_tower.json' : 'results_mn.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ hits: base[0].hit, stop: base[0].stop, ploss: base[0].ploss, pNoPloss: base[0].pNoPloss, pop: base[0].popBwn,
  total: base[0].total, econ: economics, range: repRange.slice(0, 2), hitShare: out.hitShareByClass, detect: out.detectHours }, null, 1));
