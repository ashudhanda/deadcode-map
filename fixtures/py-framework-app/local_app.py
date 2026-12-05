# Local app (batch 48): an app object created inside a function is a
# local, not a module-level entry point — the keep must not fire, so
# the file stays SAFE and the local has no finding (it is returned by
# its own function). The enclosing function itself stays REVIEW.
from fastapi import FastAPI


def make():
    app = FastAPI()
    return app


def make_version():
    return 1
