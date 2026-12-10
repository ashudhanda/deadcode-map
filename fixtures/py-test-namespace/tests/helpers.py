import os  # dead import in a test-dir helper file
import unittest

import pytest
from mylib.live import live_list

# Augmented assignment reads the imported list (batch 81): this is a
# use of the import, not a redefinition of the name.
live_list += [1]


@pytest.fixture
def shared():
    return {"x": 1}


class SharedCase(unittest.TestCase):
    def test_dummy(self):
        pass


def test_helper():
    return 1


def helper_fn():
    return 1
