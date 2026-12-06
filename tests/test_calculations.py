"""Tests for calculations module."""
from datetime import date

import pytest

from calculations import (
    calculate_age_in_years,
    calculate_boyd_bsa,
    calculate_calendar_age,
    calculate_cbnf_bsa,
    calculate_gh_dose,
    calculate_height_velocity,
    library_corrected_age,
)


class TestCalculateAgeInYears:
    def test_one_year(self):
        age = calculate_age_in_years(date(2022, 1, 1), date(2023, 1, 1))
        assert abs(age - 1.0) < 0.01

    def test_newborn(self):
        age = calculate_age_in_years(date(2023, 6, 15), date(2023, 6, 16))
        assert age > 0
        assert age < 0.01

    def test_same_day_birth_measurement(self):
        """Birth weight scenario — age is 0."""
        age = calculate_age_in_years(date(2023, 6, 15), date(2023, 6, 15))
        assert age == 0.0

    def test_five_years(self):
        age = calculate_age_in_years(date(2018, 3, 1), date(2023, 3, 1))
        assert abs(age - 5.0) < 0.02

    def test_measurement_before_birth_raises(self):
        with pytest.raises(ValueError):
            calculate_age_in_years(date(2023, 6, 15), date(2023, 6, 14))


class TestCalculateCalendarAge:
    def test_simple_years_months_days(self):
        result = calculate_calendar_age(date(2020, 1, 15), date(2023, 6, 27))
        assert result["years"] == 3
        assert result["months"] == 5
        assert result["days"] == 12

    def test_newborn(self):
        result = calculate_calendar_age(date(2023, 6, 15), date(2023, 6, 16))
        assert result["years"] == 0
        assert result["months"] == 0
        assert result["days"] == 1

    def test_exact_birthday(self):
        result = calculate_calendar_age(date(2020, 6, 15), date(2023, 6, 15))
        assert result["years"] == 3
        assert result["months"] == 0
        assert result["days"] == 0


class TestLibraryCorrectedAge:
    """Mirror of rcpchgrowth's corrected age: correction at every age (RCPCH)."""

    BIRTH = date(2024, 1, 1)

    def test_no_gestation_is_chronological(self):
        on = date(2024, 7, 1)
        assert library_corrected_age("uk-who", self.BIRTH, on, 0) == (on - self.BIRTH).days / 365.25

    def test_before_edd_negative(self):
        # 28+0 born 2024-01-01: EDD 2024-03-25.
        assert library_corrected_age("uk-who", self.BIRTH, date(2024, 2, 1), 28) < 0

    def test_uk_who_corrected_at_five_years(self):
        on = date(2029, 1, 1)
        assert library_corrected_age("uk-who", self.BIRTH, on, 28) < (on - self.BIRTH).days / 365.25

    def test_cdc_stops_at_corrected_age_2(self):
        on = date(2027, 1, 1)
        assert library_corrected_age("cdc", self.BIRTH, on, 30) == (on - self.BIRTH).days / 365.25

    def test_who_term_is_chronological(self):
        on = date(2024, 7, 1)
        assert library_corrected_age("who", self.BIRTH, on, 38) == (on - self.BIRTH).days / 365.25


class TestCalculateBoydBsa:
    def test_typical_child(self):
        bsa = calculate_boyd_bsa(20.0, 110.0)
        assert 0.7 < bsa < 0.9
        assert isinstance(bsa, float)

    def test_infant(self):
        bsa = calculate_boyd_bsa(3.5, 50.0)
        assert 0.1 < bsa < 0.3

    def test_adolescent(self):
        bsa = calculate_boyd_bsa(60.0, 165.0)
        assert 1.5 < bsa < 1.8

    def test_returns_two_decimal_places(self):
        bsa = calculate_boyd_bsa(20.0, 110.0)
        assert bsa == round(bsa, 2)


class TestCalculateCbnfBsa:
    def test_exact_table_value(self):
        assert calculate_cbnf_bsa(10.0) == 0.49

    def test_full_bnfc_rows(self):
        # Rows the old 9-point table interpolated inaccurately (BNFC, 28/09/2026).
        assert calculate_cbnf_bsa(15.0) == 0.65
        assert calculate_cbnf_bsa(25.0) == 0.92
        assert calculate_cbnf_bsa(1.5) == 0.13

    def test_interpolation_between_rows(self):
        assert calculate_cbnf_bsa(7.25) == 0.39  # between 7 kg 0.38 and 7.5 kg 0.40

    def test_minimum_weight(self):
        assert calculate_cbnf_bsa(1.0) == 0.10

    def test_below_minimum_clamps(self):
        assert calculate_cbnf_bsa(0.5) == 0.10

    def test_above_maximum_clamps_to_top_value(self):
        # Above the cBNF table (90 kg -> 2.2 m2) we clamp rather than
        # extrapolate: extrapolation produced impossible areas (~5.35 m2 at
        # the 300 kg cap) that then drove the GH dose calculation.
        assert calculate_cbnf_bsa(100.0) == 2.2
        assert calculate_cbnf_bsa(300.0) == 2.2

    def test_returns_two_decimal_places(self):
        bsa = calculate_cbnf_bsa(15.0)
        assert bsa == round(bsa, 2)


class TestCalculateHeightVelocity:
    def test_typical_velocity(self):
        result = calculate_height_velocity(106.0, 100.0, 365)
        assert result["value"] is not None
        assert abs(result["value"] - 6.0) < 0.1
        assert result["message"] is None

    def test_interval_too_short(self):
        result = calculate_height_velocity(101.0, 100.0, 90)
        assert result["value"] is None
        assert "at least 4 months" in result["message"]

    def test_no_previous_height(self):
        result = calculate_height_velocity(100.0, None, 365)
        assert result["value"] is None
        assert "requires a previous height" in result["message"]

    def test_no_current_height(self):
        result = calculate_height_velocity(None, 100.0, 365)
        assert result["value"] is None

    def test_rounds_to_one_decimal(self):
        result = calculate_height_velocity(107.3, 100.0, 365)
        assert result["value"] == round(result["value"], 1)


class TestCalculateGhDose:
    def test_initial_dose_from_bsa(self):
        result = calculate_gh_dose(0.58)
        assert result["initial_daily_dose"] == 0.58
