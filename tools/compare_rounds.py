#!/usr/bin/env python3
"""Round 1 (clinical-scale rules, no training data) vs Round 2 (model trained on the clinicians' scores,
each person scored by a model that never saw them). Prints accuracy and the kinds of mistakes.

Usage: python tools/compare_rounds.py features.csv labels.csv
  features.csv: video,grade,taps,rate,sizeFade,hes,halts,size,speed,speedFade,rhythm
"""
import csv, sys
import numpy as np
from scipy.stats import spearmanr
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import LeaveOneGroupOut, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

F = {r['video']: r for r in csv.DictReader(open(sys.argv[1]))}
L = {r['video']: r for r in csv.DictReader(open(sys.argv[2]))}
vids = sorted(v for v in F if v in L)
f = lambda v, k: float(F[v][k]) if F[v][k] not in ('', 'NaN') else float('nan')

def rule(v):
    if int(F[v]['taps']) < 5: return 4
    r, fade, hes, halts = f(v, 'rate'), f(v, 'sizeFade'), f(v, 'hes'), f(v, 'halts')
    lv = [0 if r >= 2 else 1 if r >= 1.5 else 2 if r >= 1 else 3 if r >= 0.5 else 4,
          0 if not fade <= -15 else 1 if fade > -30 else 2 if fade > -50 else 3,
          0 if hes == 0 else 1 if hes <= 2 else 2 if hes <= 5 else 3,
          3 if halts >= 1 else 0]
    return max(lv)

y = np.array([int(float(L[v]['score'])) for v in vids])
grp = np.array([L[v]['group'] for v in vids])
r1 = np.array([rule(v) for v in vids])

keys = ['rate', 'size', 'sizeFade', 'speed', 'speedFade', 'rhythm']
X = np.array([[f(v, k) if np.isfinite(f(v, k)) else 0 for k in keys] + [f(v, 'hes') + f(v, 'halts') if np.isfinite(f(v, 'hes')) else 0] for v in vids])
subj = [L[v]['subject'] for v in vids]
P = cross_val_predict(make_pipeline(StandardScaler(), LogisticRegression(max_iter=2000)), X, y, groups=subj, cv=LeaveOneGroupOut(), method='predict_proba')
r2 = np.unique(y)[P.argmax(1)]

def report(name, p):
    out = [f'## {name}', '']
    d = p - y
    out.append(f'- Exact: **{np.mean(d == 0):.0%}**, within 1 point: **{np.mean(abs(d) <= 1):.0%}**, mean error {np.mean(abs(d)):.2f} points, Spearman {spearmanr(p, y)[0]:.2f}')
    out.append(f'- Scored too high (over-scored): {np.mean(d > 0):.0%} of videos ({(d > 0).sum()}); too low (under-scored): {np.mean(d < 0):.0%} ({(d < 0).sum()}); mean bias {d.mean():+.2f} points')
    # normal vs abnormal (clinician 0 vs ≥1)
    tp = ((p >= 1) & (y >= 1)).sum(); fp = ((p >= 1) & (y == 0)).sum(); fn = ((p == 0) & (y >= 1)).sum(); tn = ((p == 0) & (y == 0)).sum()
    out.append(f'- Normal (0) vs abnormal (1+): false positives {fp}/{fp + tn} normal videos called abnormal ({fp / (fp + tn):.0%}); false negatives {fn}/{fn + tp} abnormal videos called normal ({fn / (fn + tp):.0%}); sensitivity {tp / (tp + fn):.0%}, specificity {tn / (tn + fp):.0%}')
    c = grp == 'control'
    out.append(f'- Healthy controls called abnormal: {np.mean(p[c] >= 1):.0%} (n={c.sum()}; note the clinicians themselves gave 1 to {np.mean(y[c] >= 1):.0%} of controls)')
    out.append(f'- Parkinson\'s videos called normal: {np.mean(p[~c] == 0):.0%} (n={(~c).sum()}; clinicians gave 0 to {np.mean(y[~c] == 0):.0%})')
    cls = sorted(set(y) | set(p))
    out += ['', 'Confusion (rows = clinician score, columns = predicted):', '', '| clinician \\ predicted | ' + ' | '.join(map(str, cls)) + ' | correct |', '|' + '---|' * (len(cls) + 2)]
    for a in sorted(set(y)):
        row = [((y == a) & (p == b)).sum() for b in cls]
        out.append(f'| **{a}** (n={(y == a).sum()}) | ' + ' | '.join(map(str, row)) + f' | {np.mean(p[y == a] == a):.0%} |')
    out.append('')
    return out

lines = [f'# Round 1 vs Round 2 on HUBU-FIS ({len(vids)} videos, {len(set(subj))} people)', '']
lines += report('Round 1: clinical-scale rules, no training data', r1)
lines += report('Round 2: model trained on the clinicians\' scores (leave-one-person-out)', r2)
# which rule drove round-1 over-scoring
over = r1 > y
def why(v):
    r, fade, hes, halts = f(v, 'rate'), f(v, 'sizeFade'), f(v, 'hes'), f(v, 'halts')
    s = []
    if r < 2: s.append('slow rate')
    if fade <= -15: s.append('fading')
    if hes > 0: s.append('hesitations')
    if halts >= 1: s.append('halt')
    if int(F[v]['taps']) < 5: s.append('<5 taps')
    return s
from collections import Counter
cnt = Counter(x for v, o in zip(vids, over) if o for x in why(v))
lines += ['## Why Round 1 over-scored', '', f'Features present in the {over.sum()} over-scored videos: ' + ', '.join(f'{k} {n}' for k, n in cnt.most_common()), '']
lines += ['Healthy-control tapping rate in this dataset: median {:.2f}/s; {:.0%} of controls tap slower than the 2.0/s "normal" assumed by the rules.'.format(np.median([f(v, 'rate') for v in vids if L[v]['group'] == 'control']), np.mean([f(v, 'rate') < 2 for v in vids if L[v]['group'] == 'control']))]
print('\n'.join(lines))
with open(sys.argv[3] if len(sys.argv) > 3 else '/dev/null', 'w') as fh:
    fh.write('video,clinician,round1,round2\n' + '\n'.join(f'{v},{a},{b},{c}' for v, a, b, c in zip(vids, y, r1, r2)) + '\n')
