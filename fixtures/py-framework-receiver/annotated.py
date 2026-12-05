# Annotated assignment (batch 47): `api: APIRouter = APIRouter()` is
# still an assignment node, so the receiver resolves and the handler
# is KEEP.
from fastapi import APIRouter

api: APIRouter = APIRouter()


@api.get("/x")
def handler_annotated():
    return "x"


def ann_version():
    return 1
