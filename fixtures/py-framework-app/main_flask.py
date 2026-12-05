# Flask app with a route (batch 48): same shape as main_fastapi.py,
# with the app named `application` instead of `app`.
from flask import Flask

application = Flask(__name__)


@application.route("/")
def index():
    return "Hello"


def dead_helper():
    return 1
