#!/usr/bin/env node
/*
 * run_small.js -- the regional analysis restricted to the systems that EPA counts as
 * small (10,000 people or fewer).
 *   node run_small.js
 * Writes results_small.json.
 */
'use strict';
const fs = require('fs'), path = require('path');
const M = require('./model.js');

const SEED = 20261110, N = 20000, DRAWS = 20000;
const P0 = Object.assign({}, M.DEFAULTS);
const SC = M.SCENARIOS;
const all = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/systems.json'), 'utf8'));
const systems = all.filter(s => s.scope === 1);

function quant(s, p) { const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); }
function summ(arr) { const s = Float64Array.from(arr).sort(); let t = 0; for (const v of s) t += v;
  return { mean: t / s.length, p50: quant(s, .5), p95: quant(s, .95), p99: quant(s, .99) }; }

// ---------- A. small systems only ----------
const small = systems.filter(s => s.pop <= 10000);
const acc = SC.map(() => ({ hit: [], ploss: [], pop: [], total: [], any: 0 }));
for (let c = 0; c < N; c++) {
  const { res } = M.runCampaign(small, SEED, c, P0);
  res.forEach((x, s) => { acc[s].hit.push(x.hit); acc[s].ploss.push(x.ploss); acc[s].pop.push(x.popBwn); acc[s].total.push(x.total); if (x.ploss > 0) acc[s].any++; });
}
const smallBase = SC.map((sc, s) => ({ id: sc.id, hit: summ(acc[s].hit), ploss: summ(acc[s].ploss), popBwn: summ(acc[s].pop), total: summ(acc[s].total), pAnyPloss: acc[s].any / N }));
const smallEcon = SC.slice(1).map((sc, i) => { const c = M.programCost(small, sc, P0), av = smallBase[0].total.mean - smallBase[i + 1].total.mean;
  return { id: sc.id, capital: c.capital, annual: c.annual, avoided: av, breakEven: c.annual / av }; });

const out = { meta: { generated: new Date().toISOString(), seed: SEED, campaigns: N },
  small: { nSystems: small.length, population: small.reduce((t, s) => t + s.pop, 0), base: smallBase, economics: smallEcon } };
fs.writeFileSync(path.join(__dirname, 'results_small.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ n: out.small.nSystems, pop: out.small.population,
  base: smallBase.map(b => [b.id, b.hit.mean.toFixed(2), b.pAnyPloss.toFixed(3), Math.round(b.total.mean)]),
  econ: smallEcon.map(e => [e.id, Math.round(e.annual), e.breakEven.toFixed(4)]) }));
