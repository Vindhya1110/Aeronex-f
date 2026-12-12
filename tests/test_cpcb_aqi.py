"""CPCB sub-index and PM-only indicator: the worked example from the project notes, band edges and bad input."""
import math

import pytest

from worker.aqi import PM10_BREAKPOINTS, PM25_BREAKPOINTS, category, compute_aqi, sub_index


def test_notebook_worked_example_pm25_6_is_sub_index_10():
    # Ip = (50-0)/(30-0) * (6-0) + 0 = 10
    assert sub_index(6, PM25_BREAKPOINTS) == 10


@pytest.mark.parametrize("conc,expected", [(0, 0), (30, 50), (31, 51), (60, 100), (61, 101), (90, 200), (91, 201), (120, 300), (121, 301), (250, 400), (251, 401)])
def test_pm25_published_band_edges(conc, expected):
    assert sub_index(conc, PM25_BREAKPOINTS) == expected


@pytest.mark.parametrize("conc,expected", [(0, 0), (50, 50), (51, 51), (100, 100), (101, 101), (250, 200), (251, 201), (350, 300), (351, 301), (430, 400), (431, 401)])
def test_pm10_published_band_edges(conc, expected):
    assert sub_index(conc, PM10_BREAKPOINTS) == expected


def test_mid_band_interpolation():
    assert sub_index(45, PM25_BREAKPOINTS) == 75           # 51 + (45-31) * 49/29, rounded
    assert sub_index(75, PM10_BREAKPOINTS) == 75           # 51 + (75-51) * 49/49


@pytest.mark.parametrize("bad", [None, -1, -0.1, float("nan")])
def test_missing_negative_and_nan_give_no_sub_index_not_500(bad):
    assert sub_index(bad, PM25_BREAKPOINTS) is None and sub_index(bad, PM10_BREAKPOINTS) is None


def test_very_high_and_infinite_values_are_capped_at_500():
    assert sub_index(5000, PM25_BREAKPOINTS) == 500 and sub_index(math.inf, PM10_BREAKPOINTS) == 500


def test_overall_is_the_maximum_sub_index_and_names_the_dominant_pollutant():
    r = compute_aqi(45, 300)                                # PM2.5 -> 75, PM10 -> 251..350 band -> 243
    assert r["detail"]["dominant_pollutant"] == "pm10" and r["aqi"] == r["detail"]["sub_index"]["pm10"] and r["category"] == "Poor"


def test_one_pollutant_missing_still_gives_the_other_and_none_gives_none():
    assert compute_aqi(None, 80)["detail"]["sub_index"] == {"pm25": None, "pm10": 80}
    assert compute_aqi(None, None)["aqi"] is None and compute_aqi(float("nan"), None)["aqi"] is None


def test_categories_follow_the_cpcb_scale():
    assert [category(x) for x in (50, 51, 100, 101, 200, 201, 300, 301, 400, 401, 500)] == ["Good", "Satisfactory", "Satisfactory", "Moderate", "Moderate", "Poor", "Poor", "Very Poor", "Very Poor", "Severe", "Severe"]
