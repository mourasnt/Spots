import sys
from datetime import datetime, timezone
from pathlib import Path

import fakeredis
import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


@pytest.fixture
def redis_client():
    return fakeredis.FakeRedis(decode_responses=True)


@pytest.fixture
def agora():
    return datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)
