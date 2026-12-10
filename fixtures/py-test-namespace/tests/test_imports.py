import json  # dead import in a test file
import os  # dead import in a test file
from helpers import SharedCase  # TestCase import, never referenced
from helpers import helper_fn  # used below, live
from helpers import shared  # fixture import, requested by parameter name only
from helpers import test_helper  # test* name import, never referenced
from mylib.fixtures import db  # fixture import, requested by parameter name only
from mylib.live import live_fn  # used below, live
from typing import TypeAliasType, Union


def start_something():
    return 1


def test_uses_fixtures(db, shared):
    assert True


def test_uses_helpers():
    helper_fn()
    live_fn()
    unused_local = 1  # dead local in a test function
    used_local = 2
    assert used_local == 2


def _unused_top_helper():
    return 1


def test_registered_nested():
    # A nested function registered by a decorator is live through the
    # decorator, even though nothing calls it by name (batch 81: the
    # local-grades-normally rule keeps decorated nested functions).
    # `_record` matches no framework pack's keepDecorators, so only
    # the decorator guard keeps `registered` — remove the guard and
    # this test fails.
    recorded = []

    def _record(fn):
        recorded.append(fn)
        return fn

    @_record
    def registered():
        return 1


def test_plain_nested():
    # An undecorated nested function with no callers is dead code
    # (batch 81): nothing can reach it without a reference.
    def never_called():
        return 1


def test_guards():
    # Batch 81 guards: three shapes that look dead but must not grade
    # SAFE — a human decides whether the hidden work matters.
    # (1) A `# noqa: F841` local is author-marked intentional.
    marked_unused = 1  # noqa: F841
    # (2) A local whose initializer calls a function may have side
    # effects — deleting the declaration removes the call.
    started = start_something()
    # (3) A local used by name as a string in the same function (a
    # string forward reference) is live through the string. Both
    # locals carry a call init here (the pydantic shape), so the
    # call-init guard fires first; the string guard is pinned by
    # test_string_forward_ref below.
    JSONObj = TypeAliasType('JSONObj', dict[str, JSON])
    JSON = TypeAliasType('JSON', Union[str, 'JSONObj', None])


def test_string_forward_ref():
    # A local used by name as a string in the same function (a string
    # forward reference) is live through the string. No suppression
    # marker, no call init — only the string-use guard keeps this at
    # REVIEW.
    JSONSeq = [1, 2]
    ref = "JSONSeq"
    assert ref == "JSONSeq"
