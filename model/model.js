/*
 * model.js -- Consequence model for a PLC-lockout campaign against community
 * water systems. Single source of truth: the same file is run under Node for
 * the paper's Monte Carlo results and inlined into the interactive map.
 *
 * Defensive resilience model. It contains no exploit logic and no data on
 * which real systems are exposed: exposure is a size-class probability, drawn
 * at random in every simulated campaign.
 *
 * Time unit: hours. t = 0 is Sunday 19:00 local time (campaign start).
 * Volume unit: million gallons (MG). Money: 2022-2026 US dollars as sourced.
 */
(function (root) {
  'use strict';

  // ---------- random numbers (seeded, reproducible) ----------
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash3(a, b, c) {           // mix three integers into one 32-bit seed
    let h = 2166136261 >>> 0;
    for (const v of [a, b, c]) {
      h ^= (v >>> 0); h = Math.imul(h, 16777619);
      h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
    }
    return h >>> 0;
  }
  function randn(r) {
    let u = 0; while (u === 0) u = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
  }
  function gammaDraw(r, k) {          // Marsaglia-Tsang, k > 0
    if (k < 1) return gammaDraw(r, k + 1) * Math.pow(r() || 1e-12, 1 / k);
    const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x, v; do { x = randn(r); v = 1 + c * x; } while (v <= 0);
      v = v * v * v; const u = r();
      if (u < 1 - 0.0331 * x * x * x * x) return d * v;
      if (Math.log(u || 1e-300) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  }
  function betaDraw(r, a, b) { const x = gammaDraw(r, a), y = gammaDraw(r, b); return x / (x + y); }
  function triInv(u, a, c, b) {       // triangular(min a, mode c, max b) inverse CDF
    const f = (c - a) / (b - a);
    return u < f ? a + Math.sqrt(u * (b - a) * (c - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - c));
  }

  // ---------- size classes ----------
  const CLASS_EDGES = [500, 3300, 10000, 50000, 100000];
  const CLASS_LABELS = ['25-500', '501-3,300', '3,301-10,000', '10,001-50,000', '50,001-100,000', '>100,000'];
  function sizeClass(pop) { let k = 0; while (k < CLASS_EDGES.length && pop > CLASS_EDGES[k]) k++; return k; }

  // ---------- default parameters (every value is documented in the paper) ----------
  const DEFAULTS = {
    // -- threat / exposure --
    // Share of systems with PLC/SCADA remote telemetry, by size class. Floor is
    // EPA's 2000 Community Water System Survey (Vol. II, Table 17: 3-5%, 17%,
    // 57%, 66%, 85%, 87%), raised for two decades of adoption. Index 5
    // (>100,000) is used only for the Minnesota calibration; such systems are
    // outside the modeled cohort.
    pScada: [0.05, 0.30, 0.65, 0.80, 0.90, 0.95],
    mnClassCounts: [480, 304, 89, 76, 17, 3],  // active MN community systems (EPA SDWIS, Nov 2026)
    mnSystemsHit: 36,                           // "about 36" (MNIT CISO); public floor is "more than 30"
    intensity: 1.0,                             // 1.0 = Minnesota-scale campaign
    pStopA: 3, pStopB: 17,                      // Beta prior: supply stopped in 2 of 18 described utilities
    fracSitesA: 2, fracSitesB: 3,               // share of a system's telemetry sites locked (Plymouth: 1/3 to 1/2)
    attackWindowH: 7,                           // lockouts spread over Sun 19:00 - Mon 02:00
    // -- detection --
    pAlarm: [0.15, 0.35, 0.60, 0.80, 0.90, 0.95], // working after-hours comm-loss alarm (assumption)
    tdAlarmMed: 0.5, tdAlarmSig: 0.6,           // h, alarm reaches on-call staff
    visitHour: 12.5, visitSd: 0.75,             // Monday 07:30 = t 12.5 h; staff arrival
    visitLagMax: 2.0,                           // h until the affected site is actually checked
    weeklyPop: 750, weeklyConn: 250,            // below both, Texas requires a check only every 7 days (30 TAC 290.110(c)(4)(A));
                                                // the rule covers groundwater and purchased-water systems, so SW and GU sources are excluded
    complaintLagH: 0.5,                         // customers report low pressure
    // -- response --
    tmBaseMed: 2.5, tmBaseSig: 0.8,             // h from detection to manual supply (no drilled procedure)
    tmDrillMed: 1.0, tmDrillSig: 0.5,           // h with drilled manual procedure (Braham: under 2 h)
    taBaseMedD: 5.0, taBaseSig: 1.0,            // days to restore automation without clean backups
    taBackupMedD: 1.5, taBackupSig: 0.7,        // days with tested offline backups (Plymouth: about 2)
    // -- hydraulics --
    levelMin: 0.5, levelMax: 0.9,               // tank level when supply stops
    seasonMin: 1.1, seasonCap: 2.2,             // July demand / annual average, capped by each system's MDD/ADU
    seasonDefaultRatio: 1.7,                    // MDD/ADU when a system reports no MDD
    pGroundUsable: 0.5,                         // ground storage still pumpable to the system
    ptankDrawdown: 0.3,                         // usable share of hydropneumatic tank volume
    exhaustFrac: 0.9,                           // pressure lost when 90% of the buffer is used
    repressMin: 1.0, repressMax: 3.0,           // h to refill and re-pressurize after supply returns
    bwnMedD: 2.5, bwnSig: 0.6, bwnMinD: 1.0, bwnMaxD: 10.0, // boil-water notice length (days)
    // -- costs --
    wage: 47.0,                                 // $/h loaded operator cost (BLS OOH 2025 median / ECEC wage share)
    hoursPerSiteDay: 3.0,                       // manual operation labor per locked site per day
    irMed: [8000, 15000, 40000, 60000, 90000, 150000], irSig: 0.7, // investigation, legal, outside help
    recBackupMed: 3000, recBackupSig: 0.5,      // $/site to restore a controller from a clean backup
    recNoBackupMed: 10000, recNoBackupSig: 0.6, // $/site to rebuild logic without one
    bwnUtilityPerDay: 1020,                     // $/day (Alzahrani and Tawfik 2026)
    femaWaterPerCapDay: 138,                    // $/person/day loss of potable service (FEMA 2023, 2022$)
    bwnCustMin: 3, bwnCustMode: 9, bwnCustMax: 20, // $/person/day under a boil-water notice
    // -- the phased path --
    e0A: 7, e0B: 3,                             // Phase 0 blocks the lockout: Beta mean 0.70
    e1A: 19, e1B: 1,                            // Phase 0+1: Beta mean 0.95
    adoption: 1.0,                              // share of systems that follow the path
    // phase costs
    p0HoursPerSite: 2, p0HoursFixed: 4,
    p1RouterPerSite: 243, p1InstallHours: 6, integratorRate: 200,
    p1ApnSetup: 500, p1CentralHours: 16, p1ApnPerLineMonth: 5, p1MaintFrac: 0.10,
    p2AlarmUnit: 1561.5, p2AlarmServiceYr: 339.4, p2SitesPerAlarm: 4,
    p2BackupHoursPerSiteYr: 2, p2DrillHoursYr: 16, p2ProcedureHours: 16,
    lifeYears: 5, discountRate: 0.07            // FEMA benefit-cost discount rate since April 2025 (3.1% from 2024 is a sensitivity case)
  };

  // Scenarios: which phases are in place.
  const SCENARIOS = [
    { id: 'S0', name: 'Do nothing', p0: false, p1: false, p2: false },
    { id: 'S1', name: 'Phase 0', p0: true, p1: false, p2: false },
    { id: 'S2', name: 'Phases 0-1', p0: true, p1: true, p2: false },
    { id: 'S3', name: 'Phases 0-2 (full path)', p0: true, p1: true, p2: true },
    { id: 'S4', name: 'Phase 2 only', p0: false, p1: false, p2: true }
  ];

  // ---------- demand curve ----------
  // Diurnal multiplier (mean 1.0 over 24 h): morning and evening peaks, night trough.
  function diurnalRaw(h) {
    h = ((h % 24) + 24) % 24;
    const g = (m, s) => { let d = Math.abs(h - m); d = Math.min(d, 24 - d); return Math.exp(-(d * d) / s); };
    return 1.0 + 0.35 * g(7.5, 6.0) + 0.45 * g(19.0, 8.0) - 0.45 * g(3.0, 8.0);
  }
  let DIURNAL_MEAN = 0; for (let i = 0; i < 96; i++) DIURNAL_MEAN += diurnalRaw(i / 4) / 96;
  function diurnal(h) { return diurnalRaw(h) / DIURNAL_MEAN; }
  const T0_CLOCK = 19.0;              // t = 0 is 19:00
  // Hours until `volume` (MG) is consumed, starting at time t (h since campaign
  // start), at average rate `rate` (MG/h) shaped by the diurnal curve. Returns
  // Infinity if not consumed within `horizon` hours.
  function hoursToConsume(volume, rate, t, horizon) {
    if (rate <= 0) return Infinity;
    const dt = 0.25; let used = 0;
    for (let x = 0; x < horizon; x += dt) {
      const step = rate * diurnal(T0_CLOCK + t + x + dt / 2) * dt;
      if (used + step >= volume) return x + dt * (volume - used) / step;
      used += step;
    }
    return Infinity;
  }

  // ---------- system preparation ----------
  // sys: {id,name,pop,conn,county,x,y, adu, mdd, stot, sel, ptank, nsrc}  (volumes MG, flows MGD)
  function sitesOf(sys) {
    const prod = Math.max(1, sys.nsrc || 0);
    const stor = sys.sel > 0 ? Math.max(1, Math.round(sys.sel / 0.5)) : 0;
    return Math.min(40, prod + stor);
  }
  function hitRatePerScada(P) {       // calibrated so a Minnesota-size-mix campaign hits `mnSystemsHit`
    let denom = 0; for (let k = 0; k < P.mnClassCounts.length; k++) denom += P.mnClassCounts[k] * P.pScada[k];
    return Math.min(1, P.intensity * P.mnSystemsHit / denom);
  }

  // ---------- phase costs (per system, dollars) ----------
  function phaseCosts(sys, P) {
    const n = sitesOf(sys);
    const p0 = (P.p0HoursPerSite * n + P.p0HoursFixed) * P.wage;
    const p1Cap = n * (P.p1RouterPerSite + P.p1InstallHours * P.integratorRate) + P.p1ApnSetup + P.p1CentralHours * P.integratorRate;
    const p1Ann = n * P.p1ApnPerLineMonth * 12 + P.p1MaintFrac * n * P.p1RouterPerSite;
    const nAlarm = Math.max(1, Math.ceil(n / P.p2SitesPerAlarm));
    const p2Cap = nAlarm * P.p2AlarmUnit + P.p2ProcedureHours * P.wage;
    const p2Ann = nAlarm * P.p2AlarmServiceYr + (P.p2BackupHoursPerSiteYr * n + P.p2DrillHoursYr) * P.wage;
    return { n, p0, p1Cap, p1Ann, p2Cap, p2Ann };
  }
  function crf(P) {                   // capital recovery factor
    const i = P.discountRate, n = P.lifeYears;
    return i > 0 ? i / (1 - Math.pow(1 + i, -n)) : 1 / n;
  }
  function annualCost(sys, sc, P) {   // annualized capital plus recurring
    const c = phaseCosts(sys, P); let cap = 0, ann = 0;
    if (sc.p0) cap += c.p0;
    if (sc.p1) { cap += c.p1Cap; ann += c.p1Ann; }
    if (sc.p2) { cap += c.p2Cap; ann += c.p2Ann; }
    return { capital: cap, recurring: ann, annual: cap * crf(P) + ann };
  }

  // ---------- fate: all random draws for one system in one campaign ----------
  // Drawn once and shared by every scenario (common random numbers), so that
  // scenario differences are caused by the scenario, not by sampling noise.
  // `force` = true conditions on the system being targeted (per-hit analysis).
  function drawFate(sys, seed, campaign, P, epi, force) {
    const r = mulberry32(hash3(seed, campaign, sys.idx));
    const k = sizeClass(sys.pop);
    const f = { k };
    f.uScada = r(); f.uTarget = r();
    f.scada = force || f.uScada < P.pScada[k];
    f.targeted = force || (f.scada && f.uTarget < epi.q);
    if (!f.targeted) return f;          // nothing else is needed for an untouched system
    f.uBlock = r(); f.uAdopt = r(); f.uStop = r();
    f.fracSites = betaDraw(r, P.fracSitesA, P.fracSitesB);
    f.tAttack = r() * P.attackWindowH;
    f.uAlarm = r(); f.zTdAlarm = randn(r); f.zVisit = randn(r); f.uVisitLag = r(); f.uNoVisit = r();
    f.zTm = randn(r); f.zTa = randn(r);
    f.level = P.levelMin + r() * (P.levelMax - P.levelMin);
    f.uSeason = r(); f.uGround = r(); f.uRepress = r();
    f.zBwn = randn(r); f.zIr = randn(r); f.zRec = randn(r); f.uBwnCost = r();
    return f;
  }
  // Epistemic draws shared by all systems in one campaign.
  function drawEpistemic(seed, campaign, P, fixed) {
    const r = mulberry32(hash3(seed, campaign, 0x7fffffff));
    const e = {
      pStop: betaDraw(r, P.pStopA, P.pStopB),
      e0: betaDraw(r, P.e0A, P.e0B),
      e1: betaDraw(r, P.e1A, P.e1B),
      q: hitRatePerScada(P)
    };
    if (e.e1 < e.e0) e.e1 = e.e0;       // adding a gateway never makes blocking worse
    if (fixed) {                        // point values for deterministic displays and sensitivity runs
      e.pStop = P.pStopA / (P.pStopA + P.pStopB);
      e.e0 = P.e0A / (P.e0A + P.e0B); e.e1 = P.e1A / (P.e1A + P.e1B);
    }
    return e;
  }

  // ---------- outcome of one system under one scenario ----------
  function evaluate(sys, f, sc, P, epi) {
    const out = { targeted: f.targeted, hit: false, blocked: false, stop: false, ploss: false,
      popAff: 0, outageH: 0, bwnD: 0, kAff: 0,
      tAttack: null, tDetect: null, tSupply: null, tPloss: null, tPrestore: null, tBwnEnd: null, tAuto: null,
      cLabor: 0, cIr: 0, cRec: 0, cBwnUtil: 0, cCustOut: 0, cCustBwn: 0, utility: 0, customer: 0, total: 0 };
    if (!f.targeted) return out;
    const adopts = f.uAdopt < P.adoption;
    const p0 = sc.p0 && adopts, p1 = sc.p1 && adopts, p2 = sc.p2 && adopts;
    const eff = p1 ? epi.e1 : (p0 ? epi.e0 : 0);
    if (f.uBlock < eff) { out.blocked = true; return out; }
    out.hit = true;
    const k = f.k, n = sitesOf(sys);
    const kAff = Math.max(1, Math.round(n * f.fracSites)); out.kAff = kAff;
    const fAff = kAff / n;
    const tA = f.tAttack; out.tAttack = tA;
    out.stop = f.uStop < epi.pStop;

    // hydraulics: when would pressure be lost if nobody intervened?
    let tPl = Infinity;
    if (out.stop) {
      const ratio = (sys.mdd > 0 && sys.adu > 0) ? sys.mdd / sys.adu : P.seasonDefaultRatio;
      const sMax = Math.max(P.seasonMin, Math.min(P.seasonCap, ratio));
      const season = P.seasonMin + f.uSeason * (sMax - P.seasonMin);
      const rate = sys.adu / 24 * season;                         // MG/h, whole system
      const ground = Math.max(0, sys.stot - sys.sel - sys.ptank);
      let buf = sys.sel * f.level + sys.ptank * P.ptankDrawdown;
      if (f.uGround < P.pGroundUsable) buf += ground * f.level;
      tPl = tA + hoursToConsume(buf * P.exhaustFrac, rate, tA, 24 * 14);
    }

    // detection
    const alarm = p2 || (f.uAlarm < P.pAlarm[k]);
    let tD;
    if (alarm) tD = tA + P.tdAlarmMed * Math.exp(P.tdAlarmSig * f.zTdAlarm);
    else {
      let visit = P.visitHour + P.visitSd * f.zVisit + f.uVisitLag * P.visitLagMax;
      if (sys.pop < P.weeklyPop && sys.conn < P.weeklyConn && sys.src !== 'SW' && sys.src !== 'GU') visit += 24 * Math.floor(7 * f.uNoVisit); // weekly rounds
      tD = Math.max(tA + 0.25, visit);
    }
    if (tPl + P.complaintLagH < tD) tD = tPl + P.complaintLagH;   // customers call first
    out.tDetect = tD;

    // response
    const tm = p2 ? P.tmDrillMed * Math.exp(P.tmDrillSig * f.zTm) : P.tmBaseMed * Math.exp(P.tmBaseSig * f.zTm);
    const taD = p2 ? P.taBackupMedD * Math.exp(P.taBackupSig * f.zTa) : P.taBaseMedD * Math.exp(P.taBaseSig * f.zTa);
    const tS = tD + tm; out.tSupply = tS; out.tAuto = tD + taD * 24;

    if (out.stop && tPl < tS) {
      out.ploss = true; out.tPloss = tPl;
      const repress = P.repressMin + f.uRepress * (P.repressMax - P.repressMin);
      out.tPrestore = tS + repress;
      out.outageH = out.tPrestore - tPl;
      out.bwnD = Math.min(P.bwnMaxD, Math.max(P.bwnMinD, P.bwnMedD * Math.exp(P.bwnSig * f.zBwn)));
      out.tBwnEnd = out.tPrestore + out.bwnD * 24;
      out.popAff = sys.pop * fAff;
    }

    // costs
    out.cLabor = P.hoursPerSiteDay * kAff * taD * P.wage;
    out.cIr = P.irMed[k] * Math.exp(P.irSig * f.zIr);
    out.cRec = kAff * (p2 ? P.recBackupMed * Math.exp(P.recBackupSig * f.zRec)
                          : P.recNoBackupMed * Math.exp(P.recNoBackupSig * f.zRec));
    if (out.ploss) {
      out.cBwnUtil = P.bwnUtilityPerDay * (out.bwnD + out.outageH / 24);
      out.cCustOut = P.femaWaterPerCapDay * out.popAff * out.outageH / 24;
      out.cCustBwn = triInv(f.uBwnCost, P.bwnCustMin, P.bwnCustMode, P.bwnCustMax) * out.popAff * out.bwnD;
    }
    out.utility = out.cLabor + out.cIr + out.cRec + out.cBwnUtil;
    out.customer = out.cCustOut + out.cCustBwn;
    out.total = out.utility + out.customer;
    return out;
  }

  // ---------- one campaign over the whole region ----------
  function runCampaign(systems, seed, campaign, P, opts) {
    opts = opts || {};
    const epi = drawEpistemic(seed, campaign, P, opts.fixedEpistemic);
    const scen = opts.scenarios || SCENARIOS;
    const res = scen.map(sc => ({ id: sc.id, targeted: 0, blocked: 0, hit: 0, stop: 0, ploss: 0,
      popBwn: 0, personDaysBwn: 0, personHoursOut: 0, utility: 0, customer: 0, total: 0,
      cLabor: 0, cIr: 0, cRec: 0, cBwnUtil: 0, cCustOut: 0, cCustBwn: 0,
      detail: opts.detail ? [] : null }));
    for (const sys of systems) {
      const f = drawFate(sys, seed, campaign, P, epi);
      if (!f.targeted) continue;
      for (let s = 0; s < scen.length; s++) {
        const o = evaluate(sys, f, scen[s], P, epi), R = res[s];
        R.targeted++; if (o.blocked) R.blocked++;
        if (o.hit) { R.hit++; if (o.stop) R.stop++; }
        if (o.ploss) { R.ploss++; R.popBwn += o.popAff; R.personDaysBwn += o.popAff * o.bwnD; R.personHoursOut += o.popAff * o.outageH; }
        R.utility += o.utility; R.customer += o.customer; R.total += o.total;
        R.cLabor += o.cLabor; R.cIr += o.cIr; R.cRec += o.cRec; R.cBwnUtil += o.cBwnUtil; R.cCustOut += o.cCustOut; R.cCustBwn += o.cCustBwn;
        if (R.detail) R.detail.push({ idx: sys.idx, k: f.k, o });
      }
    }
    return { epi, res };
  }

  // Annual program cost for a scenario across the region. Only systems with
  // remote telemetry have anything to fix, so cost is weighted by pScada.
  function programCost(systems, sc, P) {
    let capital = 0, recurring = 0, annual = 0;
    for (const sys of systems) {
      const w = P.pScada[sizeClass(sys.pop)] * P.adoption, c = annualCost(sys, sc, P);
      capital += w * c.capital; recurring += w * c.recurring; annual += w * c.annual;
    }
    return { capital, recurring, annual };
  }

  const api = { mulberry32, hash3, randn, betaDraw, triInv, sizeClass, CLASS_LABELS, CLASS_EDGES, DEFAULTS, SCENARIOS,
    diurnal, hoursToConsume, sitesOf, hitRatePerScada, phaseCosts, annualCost, crf, drawFate, drawEpistemic,
    evaluate, runCampaign, programCost, T0_CLOCK };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.WaterModel = api;
})(typeof window !== 'undefined' ? window : globalThis);
