"""A factory returning a class defined inside a function."""


def make_widget():
    class Inner:
        hidden = 1

    return Inner
