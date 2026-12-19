from b import _helper, shared

def live_fn():
    return shared() + 1

def _dead_local():
    return _helper() + 3
