# Entry point for the fixture: imports one marker from each module so
# every file has a live importer (otherwise each file would grade
# SAFE-dead as a file and its symbols would never be graded). The
# asserted symbols are never imported here — importing one would make
# it live and delete its finding.
from nodes import nodes_version
from other import other_version
from templatetags import tags_version

if __name__ == "__main__":
    print(nodes_version, other_version, tags_version)
