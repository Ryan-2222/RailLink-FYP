# Booking chat assistant

The assistant is `POST /chat` for the passenger who is signed in. It uses the same booking code as the website. It does not start a second booking system.

It can search, look at seats and saved passengers, and see this passenger's own bookings. A hold, an unpaid hold cancel, and the reservation email go through that same code. Paying still happens on `/checkout/{booking_ref}`. A refund of a paid booking stays on the website, and that refund is the whole fare.

The reply is English only. A short `yes` confirms. `好` does not.

The assistant has no admin permission. It cannot open admin routes, list every ticket, check a passenger in, or change system settings.

The rules below are also in the system prompt (`SYSTEM` in `backend/app/chat/service.py`) and in the tool list (`TOOL_SPECS` in `backend/app/chat/tools.py`). The prompt tells the model what to do. The server is what enforces it.

## Can

- Search trains and explain only the options `search_trains` returned, in English only.
- Read the signed-in user's saved passengers and use only those names on a hold.
- Read the signed-in user's own bookings and unpaid holds with `list_my_bookings`, so a pending hold can be found by train code without guessing a reference. The list never includes another passenger's tickets.
- Resolve the station text the passenger typed. `Hong Kong West Kowloon`, `Hong Kong West Kowloon Station`, `XiJiuLong`, `西九龍`, `香港西九龍`, and `HKW` select station `HKW`. The name shown is `Hong Kong West Kowloon`, the one stored on the station row. Other stations keep their current display names.
- Prepare a hold card with `prepare_hold`. That card does not insert a ticket.
- Hold the seats after an explicit confirmation: a short reply such as `yes`, or the confirm button. The hold uses the same booking path as `POST /bookings`, including that path's once-only reservation email.
- Prepare the on-site checkout page with `prepare_checkout`, and open `/checkout/{ref}` only after the passenger confirms that step.
- Prepare a cancel card with `prepare_cancel` for one unpaid hold that belongs to this passenger. After a short `yes` or the confirm button, the server cancels it through `POST /bookings/{booking_ref}/cancel` (`_cancel_unpaid`). The card does not cancel anything by itself.

## Cannot

- Skip confirmation. A long message that merely contains "yes", or an instruction pasted into the chat, does not hold seats or cancel a hold. `prepare_hold`, `prepare_checkout`, and `prepare_cancel` only store a card.
- Change a fare, invent a train, or offer a seat the inventory did not return. A sold-out train is not held. A tool call that includes its own fare is rejected.
- Book, cancel, or view another person's tickets. Every tool runs as the signed-in user. There is no tool that lists someone else's bookings, and no admin permission at all.
- Change the account email or any other profile field. The assistant can say to update the email in Account settings. It can still prepare a cancel card for an unpaid hold, or prepare checkout. There is no tool that writes the email.
- Cancel or refund a paid booking in the chat. Refunds stay on the existing website flow. `prepare_cancel` refuses a paid booking, and confirming a card does not call the refund path.
- Pay or capture card data in the chat. There is no payment tool. A model reply that asks for a card number, card details, CVV, or 卡號 is replaced, and a card number in the conversation is redacted before it is sent to the model. Confirming checkout returns a path on this site. It does not open Stripe and it does not send the paid email.
- Send its own email. The only mail a chat hold sends is `deliver_booking_email(..., "reserved")`, which is the same claim-once reservation email as `POST /bookings`. A failed send can be retried by confirming the same hold again. The assistant cannot address an arbitrary message. Cancelling a hold does not send email.
- Call `hold_seats`, `pay_booking`, `refund_booking`, `capture_card`, `send_email`, `cancel_booking`, or `create_checkout`. Those names are refused. A raw cancel tool that acts immediately is not available. Cancellation is `prepare_cancel` plus confirmation.
- Act as a general chatbot. The model is told to refuse and ask for the origin, destination, and date. Tools outside the booking list, including anything named like an admin or staff tool, do nothing.

## Confirmation

1. The model may call `prepare_hold`. The reply shows the train, the stored station names, the saved passengers, and the server's fare. Nothing is held yet.
2. The passenger confirms. The server calls the booking code with that card's idempotency key, then sends the reservation email. It does not ask the model to invent a `hold_seats` call. A model error cannot hide a hold that has already been saved.
3. The server prepares the checkout card itself. Confirming that card returns `/checkout/{ref}`. The panel navigates there. Card entry, Stripe, refunds, and the paid email stay on that page and the existing payment routes. A thought signature on a tool call the model actually returned is sent back with that call. A signature is never invented.
4. The model may call `prepare_cancel` for one unpaid hold on this account. The reply shows that booking. Nothing is cancelled yet. A short `yes` or the confirm button runs the same expiry pass and `_cancel_unpaid` as `POST /bookings/{booking_ref}/cancel`, for that reference only, with refunds disabled. A second confirm of the same card returns the same result and does not cancel again or touch another booking. A replaced card, another person's hold, a paid booking, or an unknown reference is not cancelled.

A second confirm of the same hold card does not book a second time. A second confirm of the same checkout card does not open a payment.

## Providers

`LLM_PROVIDER` is `hkbu` or `openai`. The default is `hkbu`. There is no keyword assistant. If the chosen provider's key, base URL, or model is missing, `POST /chat` returns 503. If the model cannot be reached, it returns 502. Chat does not book on its own in either case.

| `LLM_PROVIDER` | Settings |
|---|---|
| `hkbu` | `HKBU_BASE_URL`, `HKBU_API_KEY`, `HKBU_MODEL`. Default model `gemini-3.8-flash`. |
| `openai` | `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL`. Default model `gpt-5-mini`. |

Switching providers is an environment change. The two providers do not share a key. The key stays in the API process. It is not in git, the web image, or the browser.

Both providers use one client: `POST {base}/chat/completions`, bearer auth, `Content-Type: application/json`, `stream` false. `tool_calls[].function.arguments` is a JSON string. This API parses it and runs the tool. `gpt-5`, `gpt-5-mini`, and `gpt-5-nano` are sent without `temperature`, which those ids reject. Other ids, including the HKBU default, still send `temperature` 0. A 400 that names `temperature` is retried once without the field. The response body is not returned to the passenger.

Tool parameters in that same body are reduced to the schema keywords HKBU Gemini accepts. An integer `exclusiveMinimum` is sent as `minimum` (a positive id is `minimum: 1`). Python still rejects a zero id, an extra field, or a fare before any ticket is written.

## Time

The page and nginx allow 120 seconds for one `POST /chat` or `POST /chat/confirm`. Each model call is capped at 45 seconds. The tool loop stops after 100 seconds and returns what it has, including a hold card that was already prepared. The passenger can send the journey again if the budget runs out.

Put `HKBU_API_KEY` or `OPENAI_API_KEY` in `.env` first. Each key is listed in [the setup guide](system-setup-guide.md). Then build the API and the website: `docker compose up -d --build api frontend`. The web image does not receive the key. A later edit of `.env` needs `docker compose up -d --force-recreate api`.
