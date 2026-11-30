"""SMTP delivery. An empty SMTP_HOST raises MailNotConfigured so the caller
can skip sending. Nothing goes out until a host is set.

Tests replace `send_email`. A failure is raised to the caller; booking code
catches it and leaves the tickets as they are.

A message is plain text, plus an HTML alternative when one is given. Inline
images are CID attachments on that HTML part, not links to another server.
"""

import smtplib
from collections.abc import Sequence
from email.message import EmailMessage

from app.config import settings


class MailNotConfigured(RuntimeError):
    pass


def send_email(
    to: str,
    subject: str,
    body: str,
    *,
    html: str | None = None,
    inline_images: Sequence[tuple[str, bytes]] | None = None,
) -> None:
    host = settings.smtp_host.strip()
    if not host:
        raise MailNotConfigured("SMTP_HOST is empty")

    message = build_message(to, subject, body, html=html, inline_images=inline_images)
    if settings.smtp_use_ssl:
        smtp = smtplib.SMTP_SSL(host, settings.smtp_port, timeout=10)
    else:
        smtp = smtplib.SMTP(host, settings.smtp_port, timeout=10)
    try:
        if settings.smtp_starttls and not settings.smtp_use_ssl:
            smtp.starttls()
        if settings.smtp_username:
            smtp.login(settings.smtp_username, settings.smtp_password)
        smtp.send_message(message)
    finally:
        smtp.quit()


def build_message(
    to: str,
    subject: str,
    body: str,
    *,
    html: str | None = None,
    inline_images: Sequence[tuple[str, bytes]] | None = None,
) -> EmailMessage:
    """The message SMTP would send. Images hang off the HTML part by CID."""
    images = tuple(inline_images or ())
    if images and html is None:
        raise ValueError("inline images need an HTML part")

    message = EmailMessage()
    message["From"] = settings.smtp_from
    message["To"] = to
    message["Subject"] = subject
    message.set_content(body)
    if html is None:
        return message

    message.add_alternative(html, subtype="html")
    if not images:
        return message

    html_part = message.get_payload()[-1]
    for cid, png in images:
        if f'src="cid:{cid}"' not in html:
            raise ValueError(f"HTML does not show cid:{cid}")
        if not png.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("inline image is not a PNG")
        html_part.add_related(png, "image", "png", cid=f"<{cid}>")
    return message
