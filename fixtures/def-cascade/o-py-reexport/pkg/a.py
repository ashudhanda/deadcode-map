from pkg.b import helper

def live_fn():
    return 1

def dead_fn():
    return helper() + 2
