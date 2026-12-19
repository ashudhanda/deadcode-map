from b import helper, shared
def live_fn():
    return shared() + 1
def dead_fn():
    return helper() + 2
