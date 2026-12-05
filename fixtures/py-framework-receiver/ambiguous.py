# Ambiguous receiver (batch 47): `api` is bound to two different
# constructors in the same file, so it resolves to nothing and the
# handler stays REVIEW — a wrong resolution would KEEP a dead handler.
from fastapi import APIRouter
from flask import Flask

api = APIRouter()
api = Flask(__name__)


@api.get("/x")
def handler_ambiguous():
    return "x"


def amb_version():
    return 1
