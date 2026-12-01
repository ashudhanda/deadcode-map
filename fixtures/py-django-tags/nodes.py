# Stand-in for django.contrib.admin.templatetags.base.InclusionAdminNode:
# a node built with func=<render fn> and called by the template engine
# at render time. Only its existence matters here — the render function
# is passed to it, never called in-repo.


class InclusionNode:
    def __init__(self, name, parser, token, func=None, template_name=None):
        self.name = name
        self.func = func
        self.template_name = template_name

    def render(self, context):
        if self.func is None:
            return ""
        return self.func(context)


def nodes_version():
    return 1
