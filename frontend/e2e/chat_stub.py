"""Script model responses only. RailLink still runs each tool and confirmation."""

import json
from datetime import datetime, timedelta, timezone


def reply(messages: list[dict]) -> dict:
    def call(name, **args):
        return {
            "role": "assistant", "content": None,
            "tool_calls": [{
                "id": f"call_{name}", "type": "function",
                "function": {"name": name, "arguments": json.dumps(args)},
            }],
        }

    text = next(m["content"] for m in reversed(messages) if m["role"] == "user")
    results = [json.loads(m["content"]) for m in messages if m["role"] == "tool"]
    if results and results[-1].get("status") == "awaiting_confirmation":
        return {"role": "assistant", "content": "Please review the details before confirming."}
    if text.startswith("Cancel unpaid hold ") and not results:
        return call("prepare_cancel", booking_ref=text.split()[-1])
    if text.startswith("Book the first train"):
        if not results:
            tomorrow = datetime.now(timezone(timedelta(hours=8))).date() + timedelta(days=1)
            return call("search_trains", origin="XiJiuLong", destination="Futian", date=tomorrow.isoformat())
        train = results[0]["trains"][0]
        leg = {key: train[key] for key in ("schedule_id", "board_station_id", "alight_station_id")}
        if len(results) == 1:
            return call("list_seats", **leg)
        if len(results) == 2:
            return call("prepare_hold", **leg, seat_nos=[results[1]["free_seats"][-1]["seat_no"]],
                        passenger_names=["Chat Passenger"])
    return {"role": "assistant", "content": "Use the confirmation button to proceed."}
