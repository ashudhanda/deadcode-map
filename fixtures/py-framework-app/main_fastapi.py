# FastAPI app with a route (batch 48): `app` is used in-file by the
# decorator, so it has no finding at all; the handler is KEEP via the
# decorator; a dead exported helper in the same file is still REVIEW
# (entry semantics keep the FILE, not its symbols); the file is KEEP
# because it defines the app object.
from fastapi import FastAPI

app = FastAPI()


@app.get("/")
def read_root():
    return {"Hello": "World"}


def dead_helper():
    return 1
