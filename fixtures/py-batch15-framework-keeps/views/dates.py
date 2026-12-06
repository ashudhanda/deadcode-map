# Hand-written dynamic-reflection case. The methods below have no
# in-repo callers, but this file calls getattr() — both analyzers
# demote them to REVIEW ("cannot prove safe") instead of keeping
# them for sitting under views/. The file itself is genuinely
# unimported, so since batch 56 (views/ is no longer an entry
# pattern at all) the CLI surfaces it as a SAFE dead file — the
# web still hides it, pinned as a known gap in test/web-batch15.test.js.
class DateMixin:
    def _get_current_year(self):
        return 2026

    def _get_current_month(self):
        return 11


def _get_attr(obj, name):
    return getattr(obj, name)
