from corelib import live_fn
from corelib.core import core_fn
from shared import a_fn


def main():
    return live_fn() + core_fn() + a_fn()


if __name__ == "__main__":
    print(main())
