import pulumi
import pulumi_aws as aws

role = aws.iam.Role("role", assume_role_policy="{}")
fn = aws.lambda_.Function(
    "fn",
    runtime="python3.12",
    code=pulumi.FileArchive("./function"),
    handler="handler.handler",
    role=role.arn,
    environment={"variables": {"HANDLER": "envctrl.handler"}},
)
plain = {"handler": "plainctrl.handler"}
pulumi.export("fn", fn.name)
