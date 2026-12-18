"""SMTP delivery. Verify the server before sending credentials."""

import smtplib
import ssl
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
    if settings.smtp_username and not (settings.smtp_starttls or settings.smtp_use_ssl):
        raise MailNotConfigured("SMTP authentication requires STARTTLS or implicit TLS")

    message = build_message(to, subject, body, html=html, inline_images=inline_images)
    if settings.smtp_use_ssl:
        smtp = smtplib.SMTP_SSL(host, settings.smtp_port, timeout=10, context=ssl.create_default_context())
    else:
        smtp = smtplib.SMTP(host, settings.smtp_port, timeout=10)
    try:
        if settings.smtp_starttls and not settings.smtp_use_ssl:
            smtp.starttls(context=ssl.create_default_context())
        if settings.smtp_username:
            smtp.login(settings.smtp_username, settings.smtp_password)
        smtp.send_message(message)
    finally:
        try:
            smtp.quit()
        except smtplib.SMTPException:
            smtp.close()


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
