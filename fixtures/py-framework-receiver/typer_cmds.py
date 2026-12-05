# Hand-written Typer receiver cases (batch 47): `cli = typer.Typer()`
# makes `@cli.command` the pack's `app.command` entry.
import typer

cli = typer.Typer()
app = typer.Typer()


@cli.command()
def cmd_cli():
    pass


@app.command()
def cmd_app():
    pass


def cmds_version():
    return 1
