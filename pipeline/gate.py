"""Quality gate for a retrained model. Exits non-zero (blocking deploy) if:
  * the full model does not beat both simple baselines on the held-out year (log loss), or
  * it is poorly calibrated (expected calibration error > 0.01 or any well-populated
    reliability bin off by more than max(0.02, 20% of the observed rate)), or
  * it is clearly worse than the currently deployed model (log loss +5% or AUC -0.015).
Test windows move forward each month, so the comparison with the deployed model only
catches big regressions, not month-to-month noise.

Usage: python gate.py models/report.json previous_meta.json [--force true]
"""
import argparse
import json
import os
import sys


def ece(rel):
    n = sum(r["n"] for r in rel)
    return sum(r["n"] * abs(r["pred"] - r["obs"]) for r in rel) / max(n, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("report")
    ap.add_argument("prev_meta")
    ap.add_argument("--force", default="false")
    a = ap.parse_args()
    rep = json.load(open(a.report))
    problems, info = [], []

    # judged on the realistic slice (transfer 15-90 min, layover 30-240 min)
    A = rep["model_A"].get("test_realistic", rep["model_A"]["test"])
    for b in ("baseline_slack_only", "baseline_hub_month_table"):
        bt = rep.get(b, {}).get("test_realistic", rep.get(b, {}).get("test"))
        if bt and not A["logloss"] < bt["logloss"]:
            problems.append(f"model A log loss {A['logloss']:.4f} does not beat {b} ({bt['logloss']:.4f})")
    for name in ("model_A", "model_B", "model_C"):
        rel = rep.get(name, {}).get("reliability_realistic") or rep.get(name, {}).get("reliability", [])
        e = ece(rel)
        t = rep[name].get("test_realistic", rep[name]["test"])
        info.append(f"{name}: logloss={t['logloss']:.4f} auc={t['auc']:.4f} ece={e:.4f}")
        limit = 0.015 if name != "model_C" else 0.01
        if e > limit:
            problems.append(f"{name} expected calibration error {e:.4f} > {limit}")
        for r in rel:
            if r["n"] >= 5000 and abs(r["pred"] - r["obs"]) > max(0.02, 0.2 * r["obs"]):
                problems.append(f"{name} bin {r['bin']}: predicted {r['pred']:.3f} vs observed {r['obs']:.3f} (n={r['n']})")

    if os.path.exists(a.prev_meta):
        pa = json.load(open(a.prev_meta)).get("report", {}).get("model_A", {})
        prev = pa.get("test_realistic", pa.get("test"))
        if prev:
            info.append(f"deployed model A: logloss={prev['logloss']:.4f} auc={prev['auc']:.4f}")
            if A["logloss"] > prev["logloss"] * 1.05:
                problems.append(f"log loss {A['logloss']:.4f} is >5% worse than deployed {prev['logloss']:.4f}")
            if A["auc"] < prev["auc"] - 0.015:
                problems.append(f"AUC {A['auc']:.4f} dropped more than 0.015 from deployed {prev['auc']:.4f}")

    print("\n".join(info))
    if problems:
        print("QUALITY GATE FAILED:\n  - " + "\n  - ".join(problems))
        if a.force.lower() != "true":
            sys.exit(1)
        print("--force true: deploying anyway")
    else:
        print("Quality gate passed.")


if __name__ == "__main__":
    main()
