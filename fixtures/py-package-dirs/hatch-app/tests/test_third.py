from thirdpkg.core import live_fn


def test_live():
    assert live_fn() == 42
