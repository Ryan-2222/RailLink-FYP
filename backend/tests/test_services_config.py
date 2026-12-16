import pytest

from service_urls import is_test_service


@pytest.mark.unit
@pytest.mark.parametrize("service, url", [
    ("mysql", "mysql+pymysql://railway_tests:pw@127.0.0.1:3306/railway"),
    ("mysql", "mysql+pymysql://railway:pw@127.0.0.1:55999/railway"),
    ("redis", "redis://localhost:6379/15"),
    ("redis", "redis://127.0.0.1:6379/0"),
    ("redis", "redis://127.0.0.1:55000/0?port=6379"),
])
def test_reject_preview(service, url):
    assert not is_test_service(url, service)


@pytest.mark.unit
def test_environment_backups_are_ignored_and_public_templates_remain_available():
    import shutil
    import subprocess
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    if not (root / ".git").exists() or not shutil.which("git"):
        pytest.skip("Git attributes require a repository checkout")
    for name, hidden in [
        (".env.bak-before-preview-switch", True),
        ("mobile/.env.local", True),
        (".env.example", False),
        ("mobile/.env.example", False),
    ]:
        # Older Git also returns success for a matching exception (!pattern).
        ignored = subprocess.run(
            ["git", "check-ignore", "--no-index", "--verbose", "-z", "--stdin"],
            input=name + "\0", capture_output=True, text=True, cwd=root,
        )
        assert ignored.returncode in (0, 1)
        pattern = ignored.stdout.split("\0")[2] if ignored.stdout else ""
        assert (bool(pattern) and not pattern.startswith("!")) == hidden
        attr = subprocess.check_output(["git", "check-attr", "export-ignore", "--", name], cwd=root, text=True)
        assert attr.strip().endswith(": set" if hidden else ": unset")
