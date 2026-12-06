# Roadmap

Planned work not yet scheduled. Specifications live in `spec/`.

## Features

### Add Sogroya (somapacitan) to the GH calculator
Sogroya is a once-weekly, long-acting growth hormone. The calculator currently
models daily GH only: initial dose = 7 mg/m²/week ÷ 7, rounded to the step of
a daily pen (`GH_PEN_DEVICES` in `static/script.mjs`). Supporting Sogroya needs:

- a weekly dosing mode (dose per week, not per day) in the backend
  (`calculate_gh_dose` in `calculations.py`), UI, clipboard text and PDF;
- its pen devices, strengths and dial increments;
- the licensed paediatric dosing basis and starting dose.

**Open questions — confirm from primary sources before building:** the
paediatric starting dose and its basis (e.g. per kg vs per m²), dose
adjustment rules, and pen strengths/increments. Sources: Sogroya SmPC, BNF for
Children, and the local NHS Highland endocrine protocol.

### Plot measurements below the reference's lower limit (rcpchgrowth #101)
Upstream fix rcpchgrowth-python#101 is merged to `live` but not yet released
(checked 06/12/2026). It makes measurements below the start of the UK90 data
plottable at their exact corrected age with the raw value, with SDS and centile
left as `None`. Those starting ages are 23 weeks gestation for weight and OFC,
25 weeks for length and 42 weeks for BMI. Turner measurements before age 1
behave the same way. Decision (Stuart, 06/12/2026): adopt this once it is
released. Until then the app rejects these measurements with a 422. Needs:

- the relevant `REFERENCE_CAPABILITIES` minimums to stop rejecting, and to
  return "no reference data" instead of an SDS (`app.py`, result card,
  clipboard, PDF);
- the chart to plot the point with no centile tooltip;
- a re-run of `tests/test_reference_limits.py` against the new release. The same
  release also moves the Trisomy 21 BMI maximum from 18.82 to 18.92
  (rcpchgrowth-python#110). The guard test will fail until `constants.py`
  is updated.

## Operations

- **Uptime monitoring:** an external check on `https://growth.gm5dna.com/health`
  (also catches Watchtower not picking up a new image — the response includes
  the rcpchgrowth version).
- **Deploy downtime:** Watchtower recreates the container, so each deploy has
  about 20 seconds of Cloudflare 1033 errors. Only worth fixing (e.g. a
  second container behind the tunnel) if the tool is used in live clinics.
