"""HKW's official English name, and the labels that must still select it."""

from pathlib import Path
from types import SimpleNamespace

from app.station_names import HKW_NAME, station_code_for

ROOT = Path(__file__).resolve().parents[2]

HKW_ALIASES = (
    "HKW",
    "hkw",
    "XiJiuLong",
    "xijiulong",
    "xianggangxijiulong",
    "West Kowloon",
    "hong kong west kowloon",
    "Hong Kong West Kowloon",
    "Hong Kong West Kowloon Station",
    "西九龍",
    "西九龙",
    "香港西九龍",
    "香港西九龙",
    "西九",
)


def test_the_chat_example_names_hong_kong_west_kowloon_and_still_reads_xijiulong():
    from app.chat.provider import _parse_journey

    official = _parse_journey(
        "book the first train from Hong Kong West Kowloon to Futian tomorrow "
        "for my saved passenger"
    )
    assert official is not None
    assert official.origin == "Hong Kong West Kowloon"
    assert official.destination == "Futian"
    assert official.on is not None
    assert station_code_for(official.origin) == "HKW"

    old = _parse_journey("book the first train from XiJiuLong to Futian tomorrow")
    assert old is not None
    assert old.origin == "XiJiuLong"
    assert old.destination == "Futian"

    previous = _parse_journey(
        "book the first train from Hong Kong West Kowloon Station to Futian tomorrow"
    )
    assert previous is not None
    assert previous.origin == "Hong Kong West Kowloon Station"
    assert station_code_for(previous.origin) == "HKW"


def test_hkw_aliases_select_hkw_and_other_codes_stay():
    assert HKW_NAME == "Hong Kong West Kowloon"
    assert "Station" not in HKW_NAME
    for text in HKW_ALIASES:
        assert station_code_for(text) == "HKW", text
    assert station_code_for("  XiJiuLong  ") == "HKW"
    assert station_code_for("Futian") == "FTN"
    assert station_code_for("ShenZhenbei") == "SZN"
    assert station_code_for("Humen") == "HMN"
    assert station_code_for("GuangZhouNan") == "GZS"
    assert station_code_for("Shenzhen North") == "SZN"
    assert station_code_for("Guangzhou South") == "GZS"
    assert station_code_for("福田") == "FTN"
    assert station_code_for("虎門") == "HMN"
    assert station_code_for("廣州南") == "GZS"
    assert station_code_for("nowhere") is None


class _Stations:
    def __init__(self, rows):
        self.rows = rows

    def query(self, *_args, **_kwargs):
        return self

    def order_by(self, *_args, **_kwargs):
        return self

    def all(self):
        return self.rows


def test_chat_resolves_hkw_aliases_without_renaming_the_other_stations():
    from app.chat.tools import resolve_station

    hkw = SimpleNamespace(id=1, code="HKW", name=HKW_NAME)
    futian = SimpleNamespace(id=2, code="FTN", name="Futian")
    shenzhen = SimpleNamespace(id=3, code="SZN", name="ShenZhenbei")
    humen = SimpleNamespace(id=4, code="HMN", name="Humen")
    guangzhou = SimpleNamespace(id=5, code="GZS", name="GuangZhouNan")
    db = _Stations([hkw, futian, shenzhen, humen, guangzhou])

    for text in HKW_ALIASES:
        assert resolve_station(db, text) is hkw, text
    assert resolve_station(db, "Futian") is futian
    assert resolve_station(db, "ShenZhenbei") is shenzhen
    assert resolve_station(db, "Humen") is humen
    assert resolve_station(db, "GuangZhouNan") is guangzhou
    assert resolve_station(db, "nowhere") is None

    # An existing volume may still store the compact name. The new label
    # and the old one both select that same HKW row.
    stored = SimpleNamespace(id=1, code="HKW", name="XiJiuLong")
    legacy = _Stations([stored, futian, shenzhen, humen, guangzhou])
    assert resolve_station(legacy, HKW_NAME) is stored
    assert resolve_station(legacy, "XiJiuLong") is stored
    assert resolve_station(legacy, "Futian") is futian


def test_seed_stores_the_official_hkw_name_and_leaves_the_others():
    sql = (ROOT / "database" / "02_seed.sql").read_text(encoding="utf-8")
    seed = (ROOT / "backend" / "backup" / "seed.py").read_text(encoding="utf-8")
    screen = (ROOT / "frontend" / "src" / "lib" / "stations.ts").read_text(encoding="utf-8")

    assert f"('HKW', '{HKW_NAME}')" in sql
    assert sql.count(f"SET name = '{HKW_NAME}' WHERE code = 'HKW'") == 2
    assert "('HKW', 'Hong Kong West Kowloon Station')" not in sql
    assert "SET name = 'Hong Kong West Kowloon Station'" not in sql
    assert "('HKW', 'XiJiuLong')" not in sql
    assert "SET name = 'XiJiuLong'" not in sql
    for name in ("Futian", "ShenZhenbei", "Humen", "GuangZhouNan"):
        assert f"'{name}'" in sql
        assert f'"{name}"' in seed

    assert f'("HKW", "{HKW_NAME}")' in seed
    assert '("HKW", "XiJiuLong")' not in seed

    assert f"const HKW_NAME = '{HKW_NAME}'" in screen
    assert "HKW: HKW_NAME" in screen
    assert "XiJiuLong: HKW_NAME" in screen
    assert "'Hong Kong West Kowloon Station': HKW_NAME" in screen
    assert "'Hong Kong West Kowloon': 'Hong Kong West Kowloon Station'" not in screen
    assert "'Hong Kong West Kowloon Station'" in screen
    assert "FTN: 'Futian'" in screen
    assert "SZN: 'ShenZhenbei'" in screen
    assert "HMN: 'Humen'" in screen
    assert "GZS: 'GuangZhouNan'" in screen
    assert "'XiJiuLong'" in screen
    assert "西九龍" in screen
    assert "西九龙" in screen
    assert "香港西九龍" in screen
