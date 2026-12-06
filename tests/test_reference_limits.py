"""Guard: every age limit in REFERENCE_CAPABILITIES matches installed rcpchgrowth.

The limits are a hand-kept copy of the library's reference_data_absent() rules.
When an rcpchgrowth upgrade moves one (e.g. upstream #110: Trisomy 21 BMI
18.82 -> 18.92), this fails, so the copy is updated rather than left to drift.
"""
import pytest
from rcpchgrowth import measurement_from_sds

from constants import REFERENCE_CAPABILITIES

EPS = 1e-3  # years (~9 hours): just inside / just outside a limit


def _limits():
    for ref, caps in REFERENCE_CAPABILITIES.items():
        overrides = caps.get("method_age_overrides", {})
        for sex in sorted(caps["sexes"]):
            for method in sorted(caps["methods"]):
                lo, hi = (
                    overrides.get(f"{method}_{sex}")
                    or overrides.get(method)
                    or (caps["min_age"], caps["max_age"])
                )
                yield pytest.param(ref, sex, method, lo, hi, id=f"{ref}-{sex}-{method}")


def _library_accepts(ref, sex, method, age):
    try:
        return measurement_from_sds(
            reference=ref, requested_sds=0, measurement_method=method, sex=sex, age=age
        ) is not None
    except Exception:
        return False


@pytest.mark.parametrize("ref,sex,method,lo,hi", list(_limits()))
def test_limits_match_rcpchgrowth(ref, sex, method, lo, hi):
    assert _library_accepts(ref, sex, method, lo + EPS), "library rejects just inside our minimum"
    assert _library_accepts(ref, sex, method, hi - EPS), "library rejects just inside our maximum"
    assert not _library_accepts(ref, sex, method, lo - EPS), "library accepts below our minimum"
    assert not _library_accepts(ref, sex, method, hi + EPS), "library accepts above our maximum"
