# Hand-written Django template-tag render-function cases (batch 18:
# batch-15 research item 3). The parser function is kept by its
# @register.tag decorator; the render function it passes as
# func=<name> to the inclusion node is invoked by the template engine
# at render time, never by in-repo code — so the render function is
# KEEP, not REVIEW. Only the decorator TEXT and the same-file name
# match matter, so no Django import is needed here.
from nodes import InclusionNode


def search_form(cl):
    return {"cl": cl}


@register.tag(name="search_form")
def search_form_tag(parser, token):
    return InclusionNode(
        "search_form",
        parser,
        token,
        func=search_form,
        template_name="search_form.html",
    )


def admin_actions(context):
    return context


@register.tag("admin_actions")
def admin_actions_tag(parser, token):
    return InclusionNode(
        "admin_actions", parser, token, func=admin_actions, template_name="actions.html"
    )


# A tag whose node takes a lambda, not a named render function: no
# render function exists to keep, and the rule fires on nothing.
@register.tag(name="change_list_object_tools")
def change_list_object_tools_tag(parser, token):
    return InclusionNode(
        "change_list_object_tools",
        parser,
        token,
        func=lambda context: context,
        template_name="change_list_object_tools.html",
    )


# A tag with no same-name function in this file: the rule fires on
# nothing, and the parser itself stays KEEP by its decorator.
@register.tag(name="no_such_render_fn")
def orphan_tag(parser, token):
    return InclusionNode("no_such_render_fn", parser, token)


# A tag whose render function is named only as a string (no func=
# reference): the name match alone keeps it, in both analyzers — and
# this is the shape that proves the web check is live, because the
# web's file-level same-file rule cannot see a string as a use.
@register.tag(name="string_rendered")
def string_rendered_tag(parser, token):
    return InclusionNode("string_rendered", parser, token)


def string_rendered(context):
    return context


# A multi-line decorator: the tag name sits on its own line, and the
# name match must still fire in both parsers.
@register.tag(
    name="multi_line"
)
def multi_line_tag(parser, token):
    return InclusionNode(
        "multi_line",
        parser,
        token,
        func=multi_line,
        template_name="multi_line.html",
    )


def multi_line(context):
    return context


def _dead_private():
    return 1


def tags_version():
    return 1
