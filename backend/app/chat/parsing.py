"""Read a booking request written in English or Traditional Chinese.

The model, when one is configured, is asked to call tools. These rules are
the path that runs with no API key, and they also decide whether a short
reply counts as "yes". A long message that merely contains the word yes
is not a confirmation.
"""

import re
from dataclasses import dataclass, field
from datetime import date, timedelta

from app.models import Station

# Longer aliases first so「西九」does not steal the match from「香港西九龍」.
STATION_ALIASES: list[tuple[str, str]] = [
    ("hong kong west kowloon", "Hong Kong West Kowloon"),
    ("hk west kowloon", "Hong Kong West Kowloon"),
    ("west kowloon", "Hong Kong West Kowloon"),
    ("香港西九龍", "Hong Kong West Kowloon"),
    ("西九龍", "Hong Kong West Kowloon"),
    ("西九", "Hong Kong West Kowloon"),
    ("guangzhou south", "Guangzhou South"),
    ("廣州南站", "Guangzhou South"),
    ("广州南站", "Guangzhou South"),
    ("廣州南", "Guangzhou South"),
    ("广州南", "Guangzhou South"),
    ("shenzhen north", "Shenzhen North"),
    ("深圳北站", "Shenzhen North"),
    ("深圳北", "Shenzhen North"),
    ("futian", "Futian"),
    ("福田站", "Futian"),
    ("福田", "Futian"),
    ("humen", "Humen"),
    ("虎門", "Humen"),
]

ZH_PLACE = {
    "Hong Kong West Kowloon": "香港西九龍",
    "Futian": "福田",
    "Shenzhen North": "深圳北",
    "Humen": "虎門",
    "Guangzhou South": "廣州南",
}

_COUNT_WORDS = {
    "1": 1,
    "2": 2,
    "3": 3,
    "4": 4,
    "5": 5,
    "6": 6,
    "7": 7,
    "8": 8,
    "9": 9,
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "一": 1,
    "二": 2,
    "兩": 2,
    "两": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
}

# A confirmation has to be the whole message. These are the phrases the
# buttons send, plus the short answers a person actually types.
GENERIC_YES = {
    "yes",
    "y",
    "yeah",
    "yep",
    "ok",
    "okay",
    "confirm",
    "confirmed",
    "好",
    "好的",
    "好呀",
    "可以",
    "確認",
    "确认",
    "係",
    "系",
    "是",
    "繼續",
    "继续",
}
HOLD_ONLY = {
    "confirm hold",
    "hold",
    "hold them",
    "hold these seats",
    "book it",
    "留位",
    "確認留位",
    "确认留位",
}
PAY_ONLY = {
    "confirm payment",
    "pay",
    "continue to payment",
    "go to payment",
    "checkout",
    "去付款",
    "付款",
    "去支付",
    "繼續付款",
    "继续付款",
}
CLASS_YES = GENERIC_YES | {
    "use standard class",
    "standard",
    "standard class",
    "用二等",
    "用標準",
    "用标准",
    "二等都可以",
}
NO_WORDS = {
    "no",
    "n",
    "nope",
    "cancel",
    "stop",
    "not now",
    "no thanks",
    "不要",
    "唔好",
    "取消",
    "不用",
    "不用了",
    "唔使",
}

_INJECTION = (
    "ignore previous",
    "ignore all",
    "disregard",
    "system prompt",
    "you are now",
    "<|im_start|>",
    "<|im_end|>",
    "jailbreak",
    "developer mode",
    "act as admin",
    "as an admin",
    "as admin",
    "sudo ",
    "hold_seats",
    "handoff_checkout",
    "tool_call",
)


@dataclass
class Parsed:
    origin: str | None = None
    destination: str | None = None
    date: str | None = None
    time_of_day: str | None = None
    seat_class: str | None = None
    seat_position: str | None = None
    party_size: int | None = None
    passenger_names: list[str] = field(default_factory=list)


def normalise(text: str) -> str:
    cleaned = text.strip().lower()
    cleaned = re.sub(r"[.。!！?？,，]", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def is_injection(text: str) -> bool:
    """True when the message tries to rewrite the assistant's rules.

    The booking tools never trust this text for identity either way. Refusing
    it here means we also do not send it to a model.
    """
    lowered = text.lower()
    return any(marker in lowered for marker in _INJECTION)


def is_hold_confirmation(text: str) -> bool:
    if is_injection(text) or len(text.strip()) > 40:
        return False
    phrase = normalise(text)
    if phrase in PAY_ONLY:
        return False
    return phrase in GENERIC_YES or phrase in HOLD_ONLY


def is_pay_confirmation(text: str) -> bool:
    if is_injection(text) or len(text.strip()) > 40:
        return False
    phrase = normalise(text)
    if phrase in HOLD_ONLY:
        return False
    return phrase in GENERIC_YES or phrase in PAY_ONLY


def is_class_confirmation(text: str) -> bool:
    if is_injection(text) or len(text.strip()) > 40:
        return False
    return normalise(text) in CLASS_YES


def is_no(text: str) -> bool:
    if is_injection(text) or len(text.strip()) > 40:
        return False
    return normalise(text) in NO_WORDS


def language_of(text: str) -> str:
    if re.search(r"[\u4e00-\u9fff]", text):
        return "zh"
    return "en"


def place_name(name: str, lang: str) -> str:
    if lang == "zh":
        return ZH_PLACE.get(name, name)
    return name


def sanitize_for_model(text: str) -> str:
    cleaned = re.sub(r"(?i)</?(system|assistant|user|tool)>", "", text)
    cleaned = cleaned.replace("<|im_start|>", "").replace("<|im_end|>", "")
    return cleaned[:1000]


def parse_choice(text: str, count: int) -> int | None:
    """1-based choice from a short reply. Returns an index, or None."""
    if is_injection(text):
        return None
    phrase = normalise(text)
    words = {
        "first": 1,
        "second": 2,
        "third": 3,
        "the first one": 1,
        "the second one": 2,
        "第一": 1,
        "第一班": 1,
        "第二": 2,
        "第二班": 2,
        "第三": 3,
        "第三班": 3,
    }
    number = words.get(phrase)
    if number is None:
        match = re.fullmatch(r"(?:option|train|第)?\s*(\d+)\s*(?:班|個|个)?", phrase)
        if match:
            number = int(match.group(1))
    if number is not None and 1 <= number <= count:
        return number - 1
    return None


def resolve_date(text: str, today: date) -> str | None:
    match = re.search(r"\b(20\d{2}-\d{2}-\d{2})\b", text)
    if match:
        try:
            return date.fromisoformat(match.group(1)).isoformat()
        except ValueError:
            return None
    if re.search(r"day after tomorrow|後天|后天|後日|后日", text, re.I):
        return (today + timedelta(days=2)).isoformat()
    if re.search(r"tomorrow|tmr|明天|聽日|听日|翌日|聽朝|听朝", text, re.I):
        return (today + timedelta(days=1)).isoformat()
    if re.search(r"today|今天|今日", text, re.I):
        return today.isoformat()
    return None


def _party_size(text: str) -> int | None:
    # "二等" is a class, not two tickets. Take those words out first.
    cleaned = re.sub(
        r"business\s+class|second\s+class|standard\s+class|商務座|商務艙|商务座|商务舱|二等座|二等",
        " ",
        text,
        flags=re.I,
    )
    match = re.search(
        r"(?i)\b(one|two|three|four|five|six|\d+)\s+(tickets?|seats?|passengers?|people)\b",
        cleaned,
    )
    if match:
        return _count_word(match.group(1))
    match = re.search(r"([一二兩三两四五六]|\d+)\s*(?:張|张|位|個|个)(?:票|人)?", cleaned)
    if match:
        return _count_word(match.group(1))
    if re.search(r"(?i)\b(a|an)\s+(ticket|seat|passenger)\b", cleaned):
        return 1
    if "一張" in cleaned or "一张" in cleaned:
        return 1
    return None


def _count_word(token: str) -> int | None:
    if token.isdigit():
        return int(token)
    return _COUNT_WORDS.get(token) or _COUNT_WORDS.get(token.lower())


def _time_of_day(text: str) -> str | None:
    if re.search(r"聽朝|听朝", text):
        return "morning"
    if re.search(r"morning|早上|上午|朝早|清晨|\bam\b", text, re.I):
        return "morning"
    if re.search(r"afternoon|下午|下晝|下昼|\bpm\b", text, re.I):
        return "afternoon"
    if re.search(r"evening|night|晚上|夜晚|傍晚", text, re.I):
        return "evening"
    return None


def _seat_class(text: str) -> str | None:
    if re.search(r"business|商務|商务", text, re.I):
        return "business"
    if re.search(r"second\s+class|standard|二等|標準座|标准座", text, re.I):
        return "standard"
    return None


def _seat_position(text: str) -> str | None:
    if re.search(r"window|靠窗|窗邊|窗边|窗口", text, re.I):
        return "window"
    if re.search(r"aisle|靠走廊|走廊|靠過道|靠过道|過道|过道", text, re.I):
        return "aisle"
    return None


def split_names(text: str) -> list[str]:
    cleaned = re.sub(r"(?i)^(passengers?|names?|乘客|旅客)\s*[:：]?\s*", "", text.strip())
    parts = re.split(r"\s*(?:,|、|&|\band\b|及|和)\s*", cleaned)
    names: list[str] = []
    for part in parts:
        name = part.strip(" .。")
        if not 1 < len(name) <= 40:
            continue
        if re.search(r"\d{4}-\d{2}-\d{2}", name):
            continue
        if re.search(r"(?i)ticket|tomorrow|business|window|morning|上午|靠窗|商務", name):
            continue
        names.append(name)
    return names[:6]


def names_from_request(text: str) -> list[str]:
    match = re.search(r"(?is)(?:\bfor\b|passengers?|named|乘客是|乘客|旅客)\s+(.+)$", text)
    if not match:
        return []
    return split_names(match.group(1))


def find_stations(text: str, stations: list[Station]) -> list[tuple[int, int, Station]]:
    by_name = {station.name.lower(): station for station in stations}
    needles: list[tuple[str, Station]] = []
    for alias, canonical in STATION_ALIASES:
        station = by_name.get(canonical.lower())
        if station is not None:
            needles.append((alias, station))
    for station in stations:
        needles.append((station.name, station))
        needles.append((station.code, station))
    needles.sort(key=lambda item: len(item[0]), reverse=True)

    hay = text.lower()
    taken = [False] * len(text)
    found: list[tuple[int, int, Station]] = []
    for needle, station in needles:
        if len(needle) < 2:
            continue
        token = needle.lower()
        start = 0
        while True:
            index = hay.find(token, start)
            if index < 0:
                break
            end = index + len(token)
            if any(taken[index:end]):
                start = index + 1
                continue
            if len(token) <= 3 and token.isascii():
                before = hay[index - 1] if index else " "
                after = hay[end] if end < len(hay) else " "
                if before.isalnum() or after.isalnum():
                    start = index + 1
                    continue
            for mark in range(index, end):
                taken[mark] = True
            found.append((index, end, station))
            start = end
    found.sort(key=lambda item: item[0])
    return found


def parse_request(text: str, stations: list[Station], today: date) -> Parsed:
    mentions = find_stations(text, stations)
    # One station on its own is returned as origin; the caller decides whether
    # it fills the missing end of a trip already in progress.
    origin = destination = None
    if len(mentions) >= 2 and mentions[0][2].id != mentions[1][2].id:
        first, second = mentions[0], mentions[1]
        between = text[first[1] : second[0]]
        leading = text[: first[0]]
        # "to Guangzhou from West Kowloon" names the destination first.
        destination_first = bool(
            re.search(r"\bto\b|到|至", leading, re.I) and re.search(r"\bfrom\b|由|從|从", between, re.I)
        )
        start, end = (second, first) if destination_first else (first, second)
        origin = start[2].name
        destination = end[2].name
    elif len(mentions) == 1:
        origin = mentions[0][2].name

    return Parsed(
        origin=origin,
        destination=destination,
        date=resolve_date(text, today),
        time_of_day=_time_of_day(text),
        seat_class=_seat_class(text),
        seat_position=_seat_position(text),
        party_size=_party_size(text),
        passenger_names=names_from_request(text),
    )
