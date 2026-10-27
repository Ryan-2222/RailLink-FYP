"""Station names a passenger might type, mapped to the station code.

The name stored on the station row is what the API returns. HKW's official
English name is Hong Kong West Kowloon. Older labels, including Hong Kong
West Kowloon Station, plus pinyin and Chinese names, still select that same
code. Other stations keep their compact names.
"""

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models import Station

HKW_NAME = "Hong Kong West Kowloon"

# casefold() does not change the Chinese keys. Look up both forms so a
# key that is already folded and one that is not both resolve.
_ALIASES = {
    "hkw": "HKW",
    "xijiulong": "HKW",
    "xianggangxijiulong": "HKW",
    "west kowloon": "HKW",
    "hong kong west kowloon": "HKW",
    "hong kong west kowloon station": "HKW",
    "西九龍": "HKW",
    "西九龙": "HKW",
    "香港西九龍": "HKW",
    "香港西九龙": "HKW",
    "西九": "HKW",
    "ftn": "FTN",
    "futian": "FTN",
    "福田": "FTN",
    "szn": "SZN",
    "shenzhenbei": "SZN",
    "shenzhen north": "SZN",
    "深圳北": "SZN",
    "hmn": "HMN",
    "humen": "HMN",
    "虎門": "HMN",
    "虎门": "HMN",
    "gzs": "GZS",
    "guangzhounan": "GZS",
    "guangzhou south": "GZS",
    "廣州南": "GZS",
    "广州南": "GZS",
}


def normalised_station_text(text: str) -> str:
    return " ".join(text.strip().split())


def station_code_for(text: str) -> str | None:
    raw = normalised_station_text(text)
    if not raw:
        return None
    return _ALIASES.get(raw.casefold()) or _ALIASES.get(raw)


def station_for(db: Session, text: str) -> Station | None:
    """The station for an official name, a code, or a known alias.

    Partial names stay with the chat resolver. Search stores a code after
    this lookup, so an old label still saves HKW.
    """
    raw = normalised_station_text(text)
    if not raw:
        return None
    code = station_code_for(raw)
    clauses = [Station.name == raw, Station.code == raw]
    if code is not None:
        clauses.append(Station.code == code)
    rows = db.query(Station).filter(or_(*clauses)).all()
    found = {row.id: row for row in rows}
    if len(found) != 1:
        return None
    return next(iter(found.values()))
