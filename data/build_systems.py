#!/usr/bin/env python3
"""
build_systems.py -- assemble the study cohort.

Input  : systems_raw.psv  (one row per active community water system in the
         13-county Alamo Area region; EPA SDWIS inventory joined with TCEQ
         Drinking Water Viewer capacity records, retrieved 10 Nov 2026)
         region.geojson   (county polygons, US Census via us-atlas)
         us_cities.csv    (place coordinates, for map placement only)
Output : systems.json     (model + map input)
         cohort_summary.json (Table I of the paper)

Scope rules (stated in the paper):
  * exclude federally owned systems (military bases, VA hospital);
  * exclude wholesale-only systems with fewer than 25 residents served;
  * model systems serving 25-100,000 people; larger systems are kept in the
    file for map context but flagged scope = 0.
Missing capacity values are imputed from size-class medians and flagged.
Map positions are approximate (city served or a point inside the county);
they are for display and carry no analytical weight.
"""
import csv, json, math, re, statistics as st, sys, hashlib, os

HERE = os.path.dirname(os.path.abspath(__file__))
EDGES = [500, 3300, 10000, 50000, 100000]
LABELS = ['25-500', '501-3,300', '3,301-10,000', '10,001-50,000', '50,001-100,000', '>100,000']
def klass(pop):
    k = 0
    while k < len(EDGES) and pop > EDGES[k]: k += 1
    return k
def num(x):
    try: return float(x)
    except Exception: return None

# ---------------- read raw ----------------
cols = ['id','name','pop','conn','src','own','whl','county','city',
        'adu','mdd','stot','sel','ptank','pprc','nwl','nin','ncc','pesc','flags']
rows = []
with open(os.path.join(HERE, 'systems_raw.psv'), encoding='utf-8') as fh:
    for line in fh:
        line = line.rstrip('\n')
        if not line or line.startswith('#'): continue
        p = line.split('|')
        if len(p) < len(cols): p += [''] * (len(cols) - len(p))
        r = dict(zip(cols, p))
        for c in ['pop','conn','adu','mdd','stot','sel','ptank','pprc','nwl','nin','ncc','pesc']:
            r[c] = num(r[c])
        r['pop'] = int(r['pop'] or 0); r['conn'] = int(r['conn'] or 0)
        rows.append(r)
print('raw rows', len(rows))

# ---------------- scope ----------------
for r in rows:
    r['k'] = klass(r['pop'])
    if r['own'] == 'F': r['scope'], r['why'] = 0, 'federal'
    elif r['pop'] < 25: r['scope'], r['why'] = 0, 'wholesale-only'
    elif r['pop'] > 100000: r['scope'], r['why'] = 0, 'over 100,000'
    else: r['scope'], r['why'] = 1, ''

# ---------------- clean + impute ----------------
def med(vals):
    vals = [v for v in vals if v is not None and v > 0]
    return st.median(vals) if vals else None
inscope = [r for r in rows if r['scope'] == 1]
# Cleaning rules (records are self-reported and contain unit slips):
#  * average use outside 20-600 gal/person/day (1,500 for wholesalers) is treated as missing;
#  * a maximum-day demand below the average use is dropped;
#  * elevated storage falls back to the PESC measure when TESC is absent
#    (the two agree in all 27 systems that report both);
#  * a pressure-tank volume larger than total storage is a unit slip and is dropped.
for r in rows:
    r['imp'] = []
    for c in ['adu', 'mdd', 'stot', 'sel', 'ptank', 'pesc']:
        if r[c] is not None and r[c] <= 0: r[c] = None
    if not r['sel'] and r['pesc']: r['sel'] = r['pesc']
    if r['adu'] and r['pop'] > 0:
        gpcd = r['adu'] * 1e6 / r['pop']
        if gpcd < 20 or gpcd > (1500 if r['whl'] == 'Y' else 600): r['adu'] = None; r['imp'].append('adu-outlier')
    if r['mdd'] and r['pop'] > 0 and r['mdd'] * 1e6 / r['pop'] > (3000 if r['whl'] == 'Y' else 1500): r['mdd'] = None
    if r['mdd'] and r['adu'] and r['mdd'] < r['adu']: r['mdd'] = None
    if r['ptank'] and (r['ptank'] > 1 or (r['stot'] and r['ptank'] > r['stot'])): r['ptank'] = None
    if r['stot'] and r['conn'] > 0 and r['stot'] * 1e6 / r['conn'] > 20000: r['stot'] = None; r['imp'].append('stot-outlier')
    if not r['stot'] and (r['sel'] or r['ptank']): r['stot'] = (r['sel'] or 0) + (r['ptank'] or 0)
    if r['sel'] and r['stot'] and r['sel'] > r['stot']: r['sel'] = r['stot']
med_gpcd, med_stor_conn, med_ratio = {}, {}, {}
for k in range(6):
    g = [r for r in inscope if r['k'] == k]
    med_gpcd[k] = med([r['adu'] * 1e6 / r['pop'] for r in g if r['adu']])
    med_stor_conn[k] = med([r['stot'] * 1e6 / r['conn'] for r in g if r['stot'] and r['conn']])
    med_ratio[k] = med([r['mdd'] / r['adu'] for r in g if r['mdd'] and r['adu']])
all_gpcd = med([r['adu'] * 1e6 / r['pop'] for r in inscope if r['adu']])
all_stor = med([r['stot'] * 1e6 / r['conn'] for r in inscope if r['stot'] and r['conn']])
for r in rows:
    k = r['k']
    if not r['adu']:
        if r['mdd']: r['adu'] = r['mdd'] / (med_ratio.get(k) or 2.0)   # back out from maximum-day demand
        else: r['adu'] = (med_gpcd.get(k) or all_gpcd) * max(r['pop'], 1) / 1e6
        r['imp'].append('adu')
    if not r['stot']:
        r['stot'] = (med_stor_conn.get(k) or all_stor) * max(r['conn'], 1) / 1e6; r['imp'].append('stot')
    r['sel'] = r['sel'] or 0.0
    r['ptank'] = r['ptank'] or 0.0
    r['mdd'] = r['mdd'] or 0.0
    r['nsrc'] = int((r['nwl'] or 0) + (r['nin'] or 0) + (r['ncc'] or 0))

# ---------------- map placement ----------------
region = json.load(open(os.path.join(HERE, 'region.geojson')))
polys = {}
for f in region['features']:
    g = f['geometry']; rings = []
    if g['type'] == 'Polygon': rings = [g['coordinates'][0]]
    else: rings = [p[0] for p in g['coordinates']]
    polys[f['properties']['name'].upper()] = rings
def inside(pt, ring):
    x, y = pt; ok = False; n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]; x2, y2 = ring[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1: ok = not ok
    return ok
def in_county(pt, county):
    return any(inside(pt, ring) for ring in polys.get(county.upper(), []))
def rnd(seed):
    h = hashlib.sha256(seed.encode()).digest()
    return int.from_bytes(h[:4], 'big') / 2**32, int.from_bytes(h[4:8], 'big') / 2**32
def county_point(pwsid, county):
    rings = polys[county.upper()]
    xs = [p[0] for ring in rings for p in ring]; ys = [p[1] for ring in rings for p in ring]
    for i in range(200):
        u, v = rnd(f'{pwsid}:{i}')
        # keep away from the border so dots do not sit on county lines
        pt = (min(xs) + (0.08 + 0.84 * u) * (max(xs) - min(xs)), min(ys) + (0.08 + 0.84 * v) * (max(ys) - min(ys)))
        if in_county(pt, county): return pt
    return ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2)
cities = {}
with open(os.path.join(HERE, 'us_cities.csv'), encoding='utf-8') as fh:
    for row in csv.DictReader(fh):
        if row['STATE_CODE'] != 'TX': continue
        cities.setdefault(row['CITY'].upper(), []).append((row['COUNTY'].upper(), float(row['LONGITUDE']), float(row['LATITUDE'])))
def city_pt(city, county):
    for c, lon, lat in cities.get(city.upper(), []):
        if in_county((lon, lat), county): return (lon, lat)
    return None
used = {}
for r in rows:
    county = r['county'].split('/')[0]
    pt, how = None, ''
    name = re.sub(r'[^A-Z ]', ' ', r['name'].upper())
    # 1) a place name inside the system name (longest match first)
    cands = sorted([c for c in cities if re.search(r'\b' + re.escape(c) + r'\b', name)], key=len, reverse=True)
    for c in cands:
        pt = city_pt(c, county)
        if pt: how = 'name'; break
    # 2) the administrative city, when it lies in the county served
    if not pt and r['city']:
        pt = city_pt(r['city'], county)
        if pt: how = 'admin'
    # 3) a deterministic point inside the county
    if not pt: pt, how = county_point(r['id'], county), 'county'
    if how != 'county':   # spread systems that share a place
        key = (round(pt[0], 3), round(pt[1], 3)); n = used.get(key, 0); used[key] = n + 1
        if n:
            ang = n * 2.399963; rad = 0.035 * math.sqrt(n)
            cand = (pt[0] + rad * math.cos(ang), pt[1] + rad * math.sin(ang))
            pt = cand if in_county(cand, county) else pt
    r['lon'], r['lat'], r['place'] = round(pt[0], 4), round(pt[1], 4), how
    # A second, deliberately uninformative position: a fixed pseudo-random point inside the
    # county for every system. Published figures use it so that a marker cannot be tied to a town.
    rp = county_point(r['id'] + ':public', county)
    r['rlon'], r['rlat'] = round(rp[0], 4), round(rp[1], 4)

# ---------------- write ----------------
out = []
for i, r in enumerate(rows):
    out.append({'idx': i, 'id': r['id'], 'name': r['name'].title().replace(' Wsc', ' WSC').replace(' Sud', ' SUD').replace(' Mhp', ' MHP').replace(' Wcid', ' WCID').replace(' Mud', ' MUD').replace(' Fwsd', ' FWSD').replace('Gbra', 'GBRA').replace('Sjwtx', 'SJWTX').replace('Clwsc', 'CLWSC').replace('Crwa', 'CRWA').replace('Jbsa', 'JBSA').replace('Lcra', 'LCRA'),
        'pop': r['pop'], 'conn': r['conn'], 'county': r['county'].split('/')[0], 'k': r['k'], 'scope': r['scope'], 'why': r['why'],
        'adu': round(r['adu'], 5), 'mdd': round(r['mdd'], 5), 'stot': round(r['stot'], 5), 'sel': round(r['sel'], 5),
        'ptank': round(r['ptank'], 5), 'nsrc': r['nsrc'], 'src': r['src'], 'imp': r['imp'],
        'lon': r['lon'], 'lat': r['lat'], 'place': r['place'], 'rlon': r['rlon'], 'rlat': r['rlat']})
json.dump(out, open(os.path.join(HERE, 'systems.json'), 'w'), separators=(',', ':'))

def q(vals, p):
    vals = sorted(vals)
    if not vals: return None
    i = (len(vals) - 1) * p; lo = int(math.floor(i)); hi = int(math.ceil(i))
    return vals[lo] + (vals[hi] - vals[lo]) * (i - lo)
summary = {'n_raw': len(rows), 'n_scope': sum(r['scope'] for r in rows),
           'excluded': {w: sum(1 for r in rows if r['why'] == w) for w in ['federal', 'wholesale-only', 'over 100,000']},
           'classes': []}
def class_row(label, ks):
    g = [r for r in rows if r['scope'] == 1 and r['k'] in ks]
    if not g: return None
    days_tot = [r['stot'] / r['adu'] for r in g if r['adu'] > 0]
    days_el = [r['sel'] / r['adu'] for r in g if r['adu'] > 0 and r['sel'] > 0]
    return ({'label': label, 'n': len(g), 'pop': sum(r['pop'] for r in g),
        'with_elev': sum(1 for r in g if r['sel'] > 0),
        'stor_days_med': q(days_tot, .5), 'stor_days_q1': q(days_tot, .25), 'stor_days_q3': q(days_tot, .75),
        'elev_days_med': q(days_el, .5), 'gpcd_med': q([r['adu'] * 1e6 / r['pop'] for r in g], .5),
        'peak_ratio_med': q([r['mdd'] / r['adu'] for r in g if r['mdd'] > 0], .5),
        'nsrc_med': q([r['nsrc'] for r in g], .5),
        'imputed_adu': sum(1 for r in g if 'adu' in r['imp'] or 'adu-outlier' in r['imp']),
        'imputed_stot': sum(1 for r in g if 'stot' in r['imp'] or 'stot-outlier' in r['imp'])})
for k in range(5):
    row = class_row(LABELS[k], [k])
    if row: summary['classes'].append(row)
# Reporting classes: the single system above 50,000 people is merged into the class below it,
# so that no published table row describes one identifiable utility.
summary['display_classes'] = [class_row(LABELS[0], [0]), class_row(LABELS[1], [1]), class_row(LABELS[2], [2]), class_row('10,001-100,000', [3, 4])]
summary['placement'] = {h: sum(1 for r in rows if r['place'] == h) for h in ['name', 'admin', 'county']}
json.dump(summary, open(os.path.join(HERE, 'cohort_summary.json'), 'w'), indent=1)
print(json.dumps(summary, indent=1))
