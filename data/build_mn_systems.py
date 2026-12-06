#!/usr/bin/env python3
"""Build Minnesota model inputs for the out-of-region check.

Input
  mn_sdwis_compact.txt   all 969 active Minnesota community water systems from EPA SDWIS
                         (Envirofacts WATER_SYSTEM, retrieved 18 Nov 2026), one per line:
                         population, service connections, primary source, owner type,
                         wholesaler flag. Transcription verified against an in-browser
                         checksum of the API response (polynomial hash 252382511).
  systems.json           the Texas (Alamo Area) systems, used as donors.

Minnesota does not publish storage volumes or daily demand per system the way the
Texas Drinking Water Viewer does. Each Minnesota system therefore borrows the
hydraulic profile of a Texas system of the same size class: storage in days of
average use (total, elevated, pressure tank), the peak-to-average demand ratio,
use per person, and the number of sources. Volumes are rescaled to the Minnesota
system's population. The donor draw is repeated R times so that the results carry
the uncertainty of the transfer.

Output
  mn_systems_r{0..R-1}.json   one imputed Minnesota cohort per replicate
  mn_cohort_summary.json      counts by size class and scope
"""
import json
import os
import random

HERE = os.path.dirname(os.path.abspath(__file__))
R = 10
EDGES = [500, 3300, 10000, 50000, 100000]
LABELS = ['25-500', '501-3,300', '3,301-10,000', '10,001-50,000', '50,001-100,000', '>100,000']


def size_class(pop):
    k = 0
    while k < len(EDGES) and pop > EDGES[k]:
        k += 1
    return k


rows = []
for line in open(os.path.join(HERE, 'mn_sdwis_compact.txt')):
    f = line.split()
    if not f:
        continue
    rows.append({'pop': int(f[0]), 'conn': int(f[1]), 'src': f[2], 'own': f[3], 'whl': f[4]})
assert len(rows) == 969, len(rows)

tx = [s for s in json.load(open(os.path.join(HERE, 'systems.json'))) if s['scope'] == 1]
donors = {}
for s in tx:
    if s['adu'] <= 0:
        continue
    k = min(s['k'], 3)                  # Texas has one system above 50,000; pool 10,001-100,000
    donors.setdefault(k, []).append({
        'gpcd': s['adu'] * 1e6 / s['pop'], 'stot_d': s['stot'] / s['adu'], 'sel_d': s['sel'] / s['adu'],
        'pt_d': s['ptank'] / s['adu'], 'peak': s['mdd'] / s['adu'] if s['mdd'] else 0, 'nsrc': s['nsrc']})

summary = {'n_raw': len(rows), 'excluded': {'federal': 0, 'wholesale-only': 0, 'over 100,000': 0}, 'classes': []}
scope = []
for i, r in enumerate(rows):
    why = ''
    if r['own'] == 'F':
        why = 'federal'
    elif r['whl'] == 'Y' and r['pop'] < 25:
        why = 'wholesale-only'
    elif r['pop'] > 100000:
        why = 'over 100,000'
    if why:
        summary['excluded'][why] += 1
    scope.append(why)

for rep in range(R):
    rng = random.Random(20261118 + rep)
    out = []
    for i, r in enumerate(rows):
        k = size_class(r['pop'])
        d = rng.choice(donors[min(k, 3)])
        adu = r['pop'] * d['gpcd'] / 1e6
        out.append({'idx': i, 'id': 'MN-%04d' % i, 'pop': r['pop'], 'conn': r['conn'], 'k': k,
                    'scope': 0 if scope[i] else 1, 'why': scope[i],
                    'adu': adu, 'mdd': adu * d['peak'] if d['peak'] else 0,
                    'stot': adu * d['stot_d'], 'sel': adu * d['sel_d'], 'ptank': adu * d['pt_d'],
                    'nsrc': d['nsrc'], 'src': r['src'], 'own': r['own']})
    json.dump(out, open(os.path.join(HERE, 'mn_systems_r%d.json' % rep), 'w'))

for k in range(6):
    g = [r for i, r in enumerate(rows) if size_class(r['pop']) == k]
    summary['classes'].append({'label': LABELS[k], 'n': len(g), 'in_scope': sum(1 for i, r in enumerate(rows) if size_class(r['pop']) == k and not scope[i]),
                               'pop': sum(r['pop'] for r in g)})
summary['in_scope'] = sum(1 for w in scope if not w)
summary['pop_in_scope'] = sum(r['pop'] for i, r in enumerate(rows) if not scope[i])
summary['named'] = {'Plymouth': 76546, 'South Saint Paul': 20664, 'Maple Plain': 2174, 'Braham': 1789}
json.dump(summary, open(os.path.join(HERE, 'mn_cohort_summary.json'), 'w'), indent=1)
print(json.dumps(summary))
