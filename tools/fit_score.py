#!/usr/bin/env python3
"""Combine the finger-tapping measurements into one predicted 0–4 score, tested fairly.

Each person is left out in turn (leave-one-subject-out), so no prediction ever comes from a model
that saw that person. Reports exact / within-1-point agreement with the clinician score, MAE,
Spearman correlation, and Parkinson's-vs-control AUC (if labels.csv has a `group` column).

Usage: python tools/fit_score.py results.csv labels.csv      (pip install scikit-learn scipy)
"""
import csv, sys
import numpy as np
from scipy.stats import spearmanr
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import confusion_matrix, roc_auc_score
from sklearn.model_selection import LeaveOneGroupOut, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

KEYS = ['rate', 'size', 'sizeFade', 'speed', 'speedFade', 'rhythm', 'pauses']
res = {r['video']: r for r in csv.DictReader(open(sys.argv[1]))}
lab = {r['video']: r for r in csv.DictReader(open(sys.argv[2]))}
vids = [v for v in res if v in lab and res[v].get('rate') and res[v]['grade'] != 'retake']
X = np.array([[float(res[v][k] or 0) for k in KEYS] for v in vids])
y = np.array([int(float(lab[v]['score'])) for v in vids])
g = [lab[v].get('subject') or v for v in vids]
model = lambda: make_pipeline(StandardScaler(), LogisticRegression(max_iter=2000))
P = cross_val_predict(model(), X, y, groups=g, cv=LeaveOneGroupOut(), method='predict_proba')
cls = np.unique(y); pred = cls[P.argmax(1)]; expected = (P * cls).sum(1)
print(f'Videos: {len(vids)}, people: {len(set(g))}')
print(f'Severity: exact {np.mean(pred == y):.0%}, within 1 point {np.mean(abs(pred - y) <= 1):.0%}, '
      f'MAE {np.mean(abs(expected - y)):.2f}, Spearman {spearmanr(expected, y)[0]:.2f}')
print(f'Baseline (always the most common score): exact {np.mean(y == np.bincount(y).argmax()):.0%}')
print('Confusion matrix (rows = clinician score, columns = predicted):'); print(confusion_matrix(y, pred, labels=cls))
if all(lab[v].get('group') for v in vids):
    yb = np.array([lab[v]['group'] != 'control' for v in vids], int)
    pb = cross_val_predict(model(), X, yb, groups=g, cv=LeaveOneGroupOut(), method='predict_proba')[:, 1]
    print(f"Parkinson's vs control AUC: {roc_auc_score(yb, pb):.2f}")
