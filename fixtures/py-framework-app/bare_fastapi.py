# Bare FastAPI app (batch 48): `app = FastAPI()` with no routes and no
# importer is the server entry point — uvicorn loads it by the
# "bare_fastapi:app" string outside the repo — so the variable is
# KEEP, never REVIEW, and the file is an entry file (KEEP), not SAFE.
from fastapi import FastAPI

app = FastAPI()
