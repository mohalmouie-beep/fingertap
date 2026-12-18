# Validation on HUBU-FIS (first check against clinician scores)

**Dataset:** HUBU-FIS Finger Tapping dataset, Amo-Salas, García-Bustillo & Cubo (2025), University of Burgos / Hospital Universitario de Burgos, Zenodo, DOI [10.5281/zenodo.17738775](https://doi.org/10.5281/zenodo.17738775), licence CC-BY-4.0. 234 videos (about 20 s, 30 fps, mostly phone clips) of 118 people (Parkinson's and controls), each hand rated on MDS-UPDRS item 3.4 by clinicians. The videos are not stored here.

**Method:** hand positions extracted with `tools/extract_frames.py` (native MediaPipe, same model as the page); the page's own `analysis.js` on the first 10 taps (`tools/run-batch.cjs --frames`); measurements combined into one score with `tools/fit_score.py` (leave-one-person-out, so no prediction comes from a model that saw that person).

**Files:** `hubu-fis.csv` per-video measurements · `hubu-fis.md` correlations and averages by score · `hubu-fis-combined.txt` combined score · `hubu-fis-labels.csv` labels in the format the tools read.

## Results (December 2026, prototype version at this commit)

- All 234 videos tracked; 230 rated "Good recording", 4 "usable", none "record again".
- Strongest single measures: opening speed (Spearman −0.66), tap size (−0.60), rhythm irregularity (+0.43). Tapping rate alone is weak (−0.28).
- Combined score vs clinician: **60% exact, 95% within 1 point**, mean error 0.54 points, Spearman 0.64 (always guessing the most common score: 42% exact).
- Parkinson's vs control: AUC 0.80 (some controls are rated 1, so this is a hard split).

## Caveats

- One dataset, one site, two raters, clinic recordings: results may not carry over to home video.
- The combined score is fitted on this dataset (cross-validated by person, but not tested on an outside dataset).
- In the most severe group (score 3), taps are tiny and the detected tapping rate is high: small oscillations, possibly tremor, may be counted as taps. A tremor measure should separate these.

## Rules vs trained model (rounds)

`rounds/` compares two ways of scoring the same 234 videos:
- **Round 1:** rules written from the MDS-UPDRS 3.4 wording before looking at any score (`rounds/round1-rules.md`).
- **Round 2:** the logistic model trained on the clinicians' scores, leave-one-person-out.

Round 1 got 30% exact and 86% within 1 point; it over-scored 53% of videos, mostly because healthy people here tap at about 1.6/s, not the 2/s the rules assumed. Round 2 got 60% exact and 95% within 1 point, with balanced errors. Its weak spot is clinician score 2 (21% correct, usually called 1). Full results are in `rounds/results.md` and per video in `rounds/per-video.csv`. Script: `tools/compare_rounds.py`.
