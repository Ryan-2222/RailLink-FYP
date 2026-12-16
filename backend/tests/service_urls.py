"""Only the disposable test stack may run database-changing integration tests."""

from urllib.parse import urlsplit


def is_test_service(value, service):
    url = urlsplit(value)
    if url.hostname != "127.0.0.1" or not url.port or url.port in (3306, 6379) or url.query or url.fragment:
        return False
    if service == "mysql":
        return url.scheme == "mysql+pymysql" and url.username == "railway_tests" and url.path == "/railway"
    return url.scheme == "redis" and url.path == "/0"
