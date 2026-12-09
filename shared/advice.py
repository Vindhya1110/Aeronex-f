"""Public-health advice, cause explanations and mitigation actions: ONE place, used by the alert engine, the API and (through the API) both portals.

Honesty rules baked into the wording:
  * Advice is general guidance in line with commonly published CPCB / WHO-style recommendations. It is not medical advice.
  * A "cause" is a HYPOTHESIS from the rule set / classifier (sensor patterns), never a lab-confirmed source. Alerts say "likely".
  * Official actions are recommendations for a human decision, never commands, and they say what to verify first.
"""
from __future__ import annotations

from typing import Optional

TRAFFIC, DUST, SMOKE, UNKNOWN = "traffic", "dust", "smoke", "unknown"
SOURCE_LABEL_TO_CAUSE = {
    "probable traffic/combustion signature": TRAFFIC,
    "probable dust-dominant signature": DUST,
    "probable smoke/combustion signature": SMOKE,
}
CAUSE_NAMES = {TRAFFIC: "Vehicle exhaust and congestion", DUST: "Road and construction dust", SMOKE: "Smoke or open burning",
               UNKNOWN: "Cause not determined"}
MIN_CAUSE_CONFIDENCE = 0.4          # below this an alert says "cause not determined" instead of naming one

# CPCB National AQI categories (upper bound, name). Alerts start at "Poor".
CATEGORIES = [(50, "Good"), (100, "Satisfactory"), (200, "Moderate"), (300, "Poor"), (400, "Very Poor"), (500, "Severe")]
CATEGORY_RANK = {name: i for i, (_, name) in enumerate(CATEGORIES)}
ALERT_FROM = CATEGORY_RANK["Poor"]
SEVERITY_OF = {"Poor": "warning", "Very Poor": "critical", "Severe": "critical"}

# --- what the public should do, by AQI band -----------------------------------------------------------------------
BAND_ADVICE = {
    "Good": {"headline": "Air quality is good.", "mask": "No mask needed.", "steps": ["Enjoy outdoor activities as usual."]},
    "Satisfactory": {"headline": "Air quality is acceptable.", "mask": "No mask needed for most people.",
                     "steps": ["Unusually sensitive people may notice minor discomfort; take it easier if you do."]},
    "Moderate": {"headline": "Air quality is moderate.", "mask": "A mask is optional; people with asthma or heart disease may prefer a well-fitted N95 near traffic.",
                 "steps": ["People with lung or heart disease, older adults and children should reduce long, intense outdoor exercise.",
                           "Keep any prescribed inhaler or medication with you."]},
    "Poor": {"headline": "Air quality is poor.", "mask": "Wear a well-fitted N95 / FFP2 mask outdoors. Cloth and loose surgical masks do little against fine particles.",
             "steps": ["Avoid long outdoor exertion; move exercise indoors.",
                       "Children, older adults, pregnant women and people with asthma, heart or lung disease should limit time outdoors.",
                       "Keep windows closed near busy roads and open them only when the app shows cleaner air.",
                       "Use an air purifier with a HEPA filter indoors if you have one."]},
    "Very Poor": {"headline": "Air quality is very poor.", "mask": "Wear a well-fitted N95 / FFP2 mask whenever you go outside.",
                  "steps": ["Avoid outdoor activity; postpone outdoor sport and long walks.",
                            "Sensitive groups (children, older adults, pregnant women, people with heart or lung disease) should stay indoors.",
                            "Keep windows and doors closed; run a HEPA purifier if available.",
                            "Seek medical advice if you have breathing difficulty, chest pain, a persistent cough or unusual fatigue."]},
    "Severe": {"headline": "Air quality is severe.", "mask": "Stay indoors; if you must go out, wear a well-fitted N95 / FFP2 mask.",
               "steps": ["Avoid all outdoor exertion; everyone is affected.",
                         "Keep windows and doors closed and limit indoor sources of smoke (incense, cooking smoke, candles).",
                         "Schools and workplaces may consider moving activities indoors or online.",
                         "Seek medical help promptly for breathing difficulty or chest symptoms."]},
}

# --- cause-specific tips for the public ---------------------------------------------------------------------------
CAUSE_ADVICE = {
    TRAFFIC: ["Heavy vehicle exhaust is the likely cause: avoid busy junctions and main roads, especially at rush hour; walk or wait away from idling traffic.",
              "In a vehicle keep windows up and use recirculation mode; switch off the engine while waiting.",
              "If you can, use public transport, carpool or shift your trip outside peak hours."],
    DUST: ["Dust is the likely cause: keep away from construction sites and unpaved or freshly swept roads.",
           "Wear an N95 / FFP2 mask outdoors; wet-mop indoors instead of dry sweeping.",
           "Report uncovered construction material or heavy dust to the local municipal authority."],
    SMOKE: ["Smoke or burning is the likely cause: move away from the smell and visible smoke, and keep windows closed.",
            "Do not burn waste, leaves or plastic; report open burning to the local authority.",
            "People with asthma or heart disease should keep medication close and avoid the area."],
    UNKNOWN: ["The sensors cannot tell the cause yet; follow the general advice for this air-quality level."],
}

# --- official recommendations (decision support, never a command) -------------------------------------------------
OFFICIAL_ACTIONS = {
    TRAFFIC: {
        "headline": "Vehicle-emission signature: candidate for adaptive traffic control",
        "actions": ["Review signal timing on the main approaches into the zone: extend green phases on the congested approach and coordinate neighbouring junctions (green wave) to cut stop-start idling.",
                    "Divert heavy diesel vehicles and through-traffic away from the corridor while the episode lasts, where an alternative route exists.",
                    "Deploy traffic personnel at the busiest junctions and enforce no-idling and no-parking-on-carriageway rules.",
                    "Give priority to buses (bus lanes, signal priority) and publicise park-and-ride or public-transport options.",
                    "Run emission (PUC) checks on vehicles at the corridor."],
        "verify": "Check live traffic counts or CCTV for congestion, and compare with the PM and MQ-9 trend over the next 15 to 30 minutes before committing resources. The signature is a sensor-pattern hypothesis, not a traffic measurement.",
    },
    DUST: {
        "headline": "Dust signature: construction or road-dust control",
        "actions": ["Inspect nearby construction and demolition sites for covering, barriers and water sprinkling; issue stop-work or compliance notices where needed.",
                    "Sprinkle water and mechanically sweep (not dry-sweep) the corridor; cover or damp stockpiles of sand and debris.",
                    "Restrict dust-generating work during the episode and on windy days."],
        "verify": "Visit the site: a PM10-heavy pattern can also come from re-suspended road dust or unpaved shoulders.",
    },
    SMOKE: {
        "headline": "Smoke signature: check for open burning or stack emissions",
        "actions": ["Dispatch a field team to look for open burning of waste or biomass and for industrial stack, boiler or generator emissions.",
                    "Enforce the open-burning ban; put out fires and warn the responsible party.",
                    "Inspect nearby industrial units and diesel generator sets for compliance."],
        "verify": "Confirm on site: smoke and combustion proxies rise together for several sources, including cooking and generators.",
    },
    UNKNOWN: {
        "headline": "Source unclear from the sensors",
        "actions": ["Dispatch a field inspection to the zone and collect more data (the bus sensors can add coverage).",
                    "Check weather: calm wind and low mixing height trap pollution regardless of the source.",
                    "Issue the public health advisory for this air-quality level."],
        "verify": "Do not attribute a source until the evidence improves.",
    },
}

# --- graded response by band (illustrative: align with your local action plan) --------------------------------------
GRADED_RESPONSE = [
    {"band": "Poor (201-300)", "measures": ["Public advisory and health guidance", "Dust control on roads and construction sites", "Targeted traffic management on hotspot corridors"]},
    {"band": "Very Poor (301-400)", "measures": ["All Poor-level measures, intensified", "Restrict heavy diesel vehicles on affected corridors", "Stop dust-generating construction work", "Stricter enforcement against open burning and non-compliant industry"]},
    {"band": "Severe (401+)", "measures": ["All Very Poor measures", "Consider school and workplace advisories (indoor or online activity)", "Emergency traffic restrictions where legally available", "Daily public communication and health-facility readiness"]},
]

# --- causes of poor air and how to reduce them (shown on both portals, public wording vs official wording) ----------------
CAUSES = [
    {"key": TRAFFIC, "name": CAUSE_NAMES[TRAFFIC],
     "what": "Exhaust from petrol, diesel and CNG vehicles, worst in congestion, idling and stop-start traffic; tyre and brake wear add particles.",
     "signature": "PM2.5 and PM10 rise together at rush hours with the carbon-monoxide-sensitive MQ-9 sensor rising faster than MQ-2 and MQ-135.",
     "reduce_short": ["Smoother traffic flow through adaptive signal timing", "Keep heavy diesel vehicles off affected corridors", "No-idling enforcement"],
     "reduce_long": ["Better public transport and bus priority", "Cleaner fleets (CNG, electric) and vehicle emission testing", "Walkable and cyclable streets, parking policy"],
     "citizen": ["Use public transport, carpool, walk or cycle", "Keep vehicles tuned and switch the engine off at red lights and while waiting"]},
    {"key": DUST, "name": CAUSE_NAMES[DUST],
     "what": "Dust from construction and demolition, unpaved or broken roads, and re-suspended road dust.",
     "signature": "PM10 is much higher than PM2.5 (ratio about 2 or more) while the gas sensors stay near their baselines.",
     "reduce_short": ["Water sprinkling and mechanical (wet) sweeping", "Cover sand, soil and debris; screens and barriers at sites", "Pause dust-heavy work on bad days"],
     "reduce_long": ["Paved shoulders and greenery along roads", "Enforced construction dust-management rules", "Controlled disposal of construction waste"],
     "citizen": ["Report uncovered construction material", "Avoid dry sweeping; wet-mop instead"]},
    {"key": SMOKE, "name": CAUSE_NAMES[SMOKE],
     "what": "Burning of garbage, leaves, plastics or biomass, industrial stacks and boilers, and diesel generator sets.",
     "signature": "Sharp PM2.5 rise with MQ-2 and MQ-135 rising together, faster than MQ-9.",
     "reduce_short": ["Find and stop open burning", "Inspect nearby industrial units and generators"],
     "reduce_long": ["Reliable waste collection so people do not burn it", "Industrial emission limits and monitoring", "Grid power or clean backup to replace diesel generators"],
     "citizen": ["Never burn waste, leaves or plastic", "Report open burning to the local authority"]},
    {"key": "weather", "name": "Weather that traps pollution",
     "what": "Calm winds, cooler nights and a shallow mixing layer (common in winter) hold emissions near the ground, so the same sources give a higher reading.",
     "signature": "Slow, citywide rise across several zones at once, often worst at night and early morning.",
     "reduce_short": ["Act earlier on local sources when calm weather is forecast"],
     "reduce_long": ["Sustained cuts to emissions are the only lasting remedy; weather only decides how bad the same emissions look"],
     "citizen": ["Check the forecast and plan outdoor time for cleaner hours"]},
]

SUPPORT_NOTE = ("General guidance, not medical advice. Aeronex readings come from low-cost, prototype sensors and are indicative; "
                "the stated cause is a sensor-pattern hypothesis, not a laboratory result.")


def cause_of(label: Optional[str], confidence: Optional[float]) -> str:
    """Map a source-hypothesis label to a cause key; below MIN_CAUSE_CONFIDENCE (or an abstention) it is UNKNOWN."""
    c = SOURCE_LABEL_TO_CAUSE.get(label or "")
    return c if c and (confidence or 0) >= MIN_CAUSE_CONFIDENCE else UNKNOWN


def category_of(aqi: Optional[float]) -> Optional[str]:
    if aqi is None:
        return None
    return next(name for top, name in CATEGORIES if aqi <= top) if aqi <= 500 else "Severe"


def public_advice(category: str, cause: str) -> dict:
    """What a resident should do: mask guidance and steps for the band, plus cause-specific tips."""
    band = BAND_ADVICE.get(category) or BAND_ADVICE["Moderate"]
    return {"headline": band["headline"], "mask": band["mask"], "steps": list(band["steps"]) + (CAUSE_ADVICE.get(cause, CAUSE_ADVICE[UNKNOWN]) if category in ("Moderate", "Poor", "Very Poor", "Severe") else [])}
