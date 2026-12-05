# Hand-written FastAPI receiver cases (batch 47): a route handler is
# kept when its decorator's receiver resolves to a framework
# constructor in the same file — `api = APIRouter()` makes `@api.post`
# the pack's `router.post` entry, even though the variable is not
# named `router`. The canonical spellings still keep via the raw
# decorator text; a receiver bound to a non-framework value, or a
# method the pack does not list, stays REVIEW.
from fastapi import APIRouter, FastAPI

app = FastAPI()
router = APIRouter()
api = APIRouter()
r1 = APIRouter()
users_router = APIRouter()
plain = object()


@app.get("/a")
def handler_app():
    return {}


@router.get("/b")
def handler_router():
    return {}


@api.post("/c")
def handler_api():
    return {}


@r1.get("/d")
def handler_r1():
    return {}


@users_router.get("/e")
def handler_users_router():
    return {}


@plain.get("/f")
def handler_plain():
    return {}


@api.unknown("/g")
def handler_unknown_method():
    return {}


def routes_version():
    return 1
