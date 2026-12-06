# Django-style view module nothing imports: the file is genuinely dead
# (views/ is not a framework entry directory anywhere), must surface.
def orphan_view(request):
    return 'x'
