# Negative controls for the tag-name rule: the rule is same-file only,
# and only module-level functions count.


# A function with the same name as a tag registered in ANOTHER file
# (templatetags.py) is not that tag's render function: it is an
# ordinary exported function, REVIEW, never KEEP.
def search_form(cl):
    return {"cl": cl}


def _dead_outer():
    # A local function sharing a tag name is a coincidence, not the
    # render function: it is nested, never called, and grades on its
    # own evidence, never KEEP.
    def admin_actions(context):
        return context

    return 1


def other_version():
    return 1
