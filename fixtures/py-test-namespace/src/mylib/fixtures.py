import pytest


@pytest.fixture
def db():
    return {"x": 1}


@pytest.fixture
def never_requested():
    return {"x": 2}


def plain_helper():
    return 1
