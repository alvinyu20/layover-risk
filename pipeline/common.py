"""Shared helpers: time zones, holidays, monthly aggregate statistics."""
from __future__ import annotations

import functools

import numpy as np
import pandas as pd


@functools.lru_cache(maxsize=1)
def airport_db():
    import airportsdata
    return airportsdata.load("IATA")


def tz_of(codes: pd.Series) -> pd.Series:
    db = airport_db()
    uniq = pd.unique(codes.astype(str))
    m = {c: db.get(c, {}).get("tz") or "America/New_York" for c in uniq}
    return codes.astype(str).map(m)


def local_to_utc(date: pd.Series, hhmm: pd.Series, tz: pd.Series) -> pd.Series:
    """date (datetime64 midnight) + hhmm local time in tz -> UTC timestamps (tz-naive, UTC)."""
    hh = (hhmm.astype("float64") // 100)
    mm = (hhmm.astype("float64") % 100)
    local = date + pd.to_timedelta(hh * 60 + mm, unit="m")
    out = pd.Series(pd.NaT, index=date.index, dtype="datetime64[ns]")
    for z, idx in tz.groupby(tz).groups.items():
        loc = local.loc[idx]
        utc = (loc.dt.tz_localize(z, ambiguous="NaT", nonexistent="shift_forward")
               .dt.tz_convert("UTC").dt.tz_localize(None))
        out.loc[idx] = utc
    return out


def utc_to_local_hour(ts: pd.Series, tz: pd.Series) -> pd.Series:
    """Fractional local hour of day (0-24) for UTC timestamps."""
    out = pd.Series(np.nan, index=ts.index)
    for z, idx in tz.groupby(tz).groups.items():
        loc = ts.loc[idx].dt.tz_localize("UTC").dt.tz_convert(z)
        out.loc[idx] = loc.dt.hour + loc.dt.minute / 60.0
    return out


def holiday_distance(dates: pd.Series) -> pd.Series:
    """Days to the nearest major US travel holiday (capped at 15)."""
    from pandas.tseries.holiday import USFederalHolidayCalendar
    y0, y1 = dates.min().year - 1, dates.max().year + 1
    hol = USFederalHolidayCalendar().holidays(f"{y0}-01-01", f"{y1}-12-31")
    extra = []
    for y in range(y0, y1 + 1):
        extra += [pd.Timestamp(f"{y}-12-24"), pd.Timestamp(f"{y}-12-31")]
    hol = np.sort(np.concatenate([hol.values, np.array(extra, dtype="datetime64[ns]")]))
    d = dates.values.astype("datetime64[D]").astype("int64")
    h = hol.astype("datetime64[D]").astype("int64")
    pos = np.searchsorted(h, d)
    left = np.abs(d - h[np.clip(pos - 1, 0, len(h) - 1)])
    right = np.abs(h[np.clip(pos, 0, len(h) - 1)] - d)
    return pd.Series(np.minimum(np.minimum(left, right), 15), index=dates.index).astype("float32")


def prepare_month(df: pd.DataFrame) -> pd.DataFrame:
    """Add UTC schedule times, effective arrival delay and outcome flags."""
    df = df.copy()
    df = df[df["crs_dep"].notna() & df["crs_elapsed"].notna()]
    df["tz_o"] = tz_of(df["origin"])
    df["tz_d"] = tz_of(df["dest"])
    df["dep_utc"] = local_to_utc(df["date"], df["crs_dep"].astype("float64"), df["tz_o"])
    df["arr_utc"] = df["dep_utc"] + pd.to_timedelta(df["crs_elapsed"].astype("float64"), unit="m")
    reached = (df["diverted"] == 1) & (df.get("div_reached", 0) == 1) & df["div_arr_delay"].notna()
    df["arr_eff"] = df["arr_delay"].where(df["diverted"] == 0, df["div_arr_delay"].where(reached))
    df["fail"] = ((df["cancelled"] == 1) | ((df["diverted"] == 1) & ~reached)).astype("int8")
    # sanity: a non-failed flight must have an arrival delay
    df.loc[(df["fail"] == 0) & df["arr_eff"].isna() & (df["cancelled"] == 0), "fail"] = 1
    df["arr_hr"] = utc_to_local_hour(df["arr_utc"], df["tz_d"]).astype("float32")
    df["dep_hr"] = utc_to_local_hour(df["dep_utc"], df["tz_o"]).astype("float32")
    return df


# ---------------------------------------------------------------- trailing statistics

def month_aggregates(df: pd.DataFrame) -> dict[str, pd.DataFrame]:
    """Sufficient statistics (sums + counts) per key for one month, so they can be pooled."""
    d = df.assign(
        ok_arr=(df["fail"] == 0).astype("int32"),
        a15=((df["arr_eff"] > 15) | (df["fail"] == 1)).astype("int32"),
        a60=((df["arr_eff"] > 60) | (df["fail"] == 1)).astype("int32"),
        asum=df["arr_eff"].clip(-30, 240).fillna(0) * (df["fail"] == 0),
        dok=(df["cancelled"] == 0).astype("int32"),
        d15=((df["dep_delay"] > 15) & (df["cancelled"] == 0)).astype("int32"),
        dearly=((df["dep_delay"] <= -5) & (df["cancelled"] == 0)).astype("int32"),
        dsum=df["dep_delay"].clip(-30, 240).fillna(0) * (df["cancelled"] == 0),
        cx=(df["cancelled"] == 1).astype("int32"),
        n=1,
    )
    cols = ["n", "ok_arr", "a15", "a60", "asum", "dok", "d15", "dearly", "dsum", "cx"]
    keys = {
        "fl": ["mkt", "mkt_fl", "origin", "dest"],
        "route": ["mkt", "origin", "dest"],
        "apt_arr": ["dest"],
        "apt_dep": ["origin"],
        "mkt_net": ["mkt"],
        "mkt_hub_dep": ["mkt", "origin"],
        "mkt_hub_arr": ["mkt", "dest"],
    }
    return {k: d.groupby(v, observed=True)[cols].sum().reset_index() for k, v in keys.items()}


def pool(aggs: list[pd.DataFrame], key: list[str]) -> pd.DataFrame:
    a = pd.concat(aggs).groupby(key, observed=True).sum().reset_index()
    n = a["n"].clip(lower=1)
    oka = a["ok_arr"].clip(lower=1)
    dok = a["dok"].clip(lower=1)
    out = a[key].copy()
    out["n"] = a["n"].astype("float32")
    out["a15"] = (a["a15"] / n).astype("float32")
    out["a60"] = (a["a60"] / n).astype("float32")
    out["amean"] = (a["asum"] / oka).astype("float32")
    out["d15"] = (a["d15"] / dok).astype("float32")
    out["dearly"] = (a["dearly"] / dok).astype("float32")
    out["dmean"] = (a["dsum"] / dok).astype("float32")
    out["cx"] = (a["cx"] / n).astype("float32")
    return out
