"""Fixed-recipient plain-text notification. No credentials in arguments/logs."""
import json
import os
import smtplib
import ssl
import sys
import re
from email.message import EmailMessage
from email.utils import formatdate

def main():
    record = json.load(sys.stdin)
    sender = os.environ["PAPEREAD_FEEDBACK_SMTP_USER"]
    recipient = os.environ["PAPEREAD_FEEDBACK_MAIL_TO"]
    password = os.environ["PAPEREAD_FEEDBACK_SMTP_PASSWORD"]
    for address in (sender, recipient):
        if not re.fullmatch(r"[A-Za-z0-9_.+\-]+@[A-Za-z0-9.\-]+", address):
            return 76
    if not re.fullmatch(r"[a-f0-9-]{36}", record["id"]):
        return 76
    message = EmailMessage()
    message["From"] = sender
    message["To"] = recipient
    message["Subject"] = "Paperead 新反馈提醒"
    message["Date"] = formatdate(localtime=False)
    message["Message-ID"] = f'<feedback-{record["id"]}@paperead.cn>'
    issue_page = "https://gitee.com/deng_xiaohui/paperead_issue/issues"
    issue = record.get("issueUrl")
    if not isinstance(issue, str) or not re.fullmatch(re.escape(issue_page)+r"/[A-Za-z0-9_-]+", issue):
        issue = issue_page
    message.set_content(f'收到新的 Paperead 反馈。\n\n编号：{record["id"]}\n时间（UTC）：{record["createdAt"]}\n标题：{record["title"]}\n截图数量：{record["imageCount"]}\n\n反馈仓库：{issue}\nIssue 可能仍在后台创建。',cte='quoted-printable')
    client = None
    # Before DATA, failures cannot have accepted a message. After DATA begins, timeouts
    # are ambiguous; hold for administrator review rather than automatically duplicate.
    try:
        client = smtplib.SMTP_SSL("smtp.qq.com", 465, timeout=18, context=ssl.create_default_context())
        client.login(sender, password)
        code, _ = client.mail(sender)
        if code != 250:
            return 75 if 400 <= code < 500 else 76
        code, _ = client.rcpt(recipient)
        if code not in (250, 251):
            return 75 if 400 <= code < 500 else 76
    except smtplib.SMTPAuthenticationError:
        return 76
    except Exception:
        return 75
    try:
        code, _ = client.data(message.as_bytes(policy=message.policy.clone(linesep="\r\n")))
        return 0 if code == 250 else (75 if 400 <= code < 500 else 76)
    except smtplib.SMTPDataError as e:
        return 75 if 400 <= e.smtp_code < 500 else 76
    except Exception:
        return 76
    finally:
        try:
            client.close()
        except Exception:
            pass

if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(76)
