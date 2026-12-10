def live_fn():
    return 1


# A module-level list, used only through augmented assignment in a
# test file (batch 81: `lst += [...]` is a use, not a redefinition).
live_list = []
