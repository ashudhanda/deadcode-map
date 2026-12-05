# Hand-written Flask receiver cases (batch 47): `application =
# Flask(__name__)` makes `@application.route` the pack's `app.route`
# entry, and `bp = Blueprint(...)` makes `@bp.route` the pack's
# `blueprint.route` entry — both were REVIEW before receiver
# resolution, because the decorator text names neither `app` nor
# `blueprint`.
from flask import Blueprint, Flask

app = Flask(__name__)
application = Flask(__name__)
bp = Blueprint("auth", __name__)


@app.route("/a")
def view_app():
    return "a"


@application.route("/b")
def view_application():
    return "b"


@bp.route("/c")
def view_bp():
    return "c"


def views_version():
    return 1
