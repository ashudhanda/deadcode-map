# Ambiguous receiver (batch 48): `api` is bound to two different
# constructors in the same file, so it resolves to nothing (batch 47
# deletes ambiguous names from the map) and stays REVIEW; the file
# defines no app object, so it stays SAFE.
from fastapi import APIRouter
from flask import Flask

api = APIRouter()
api = Flask(__name__)
