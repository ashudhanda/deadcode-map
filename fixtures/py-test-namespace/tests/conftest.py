import json  # dead import in conftest.py
from hooks import pytest_collection_modifyitems  # pytest_ hook import, never referenced

pytest_plugins = ["mylib.fixtures"]
