# Entry point for the fixture: imports one marker from each
# module so every file has a live importer (otherwise each file
# would grade SAFE-dead as a file and its symbols would never be
# graded). The asserted symbols are never imported here — importing
# one would make it live and delete its finding.
from ambiguous import amb_version
from annotated import ann_version
from fastapi_routes import routes_version
from flask_views import views_version
from typer_cmds import cmds_version

if __name__ == "__main__":
    print(amb_version, ann_version, routes_version, views_version, cmds_version)
