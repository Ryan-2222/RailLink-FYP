"""SMTP delivery. Development points this at Mailpit so nothing real goes out.

Tests replace `send_email`. A failure is raised to the caller; booking code
catches it and leaves the tickets as they are.
"""

import smtplib
from email.message import EmailMessage

from app.config import settings


class MailNotConfigured(RuntimeError):
    pass


def send_email(to: str, subject: str, body: str) -> None:
    host = settings.smtp_host.strip()
    if not host:
        raise MailNotConfigured("SMTP_HOST is empty")

    message = EmailMessage()
    message["From"] = settings.smtp_from
    message["To"] = to
    message["Subject"] = subject
    message.set_content(body)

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
