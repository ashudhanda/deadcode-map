import * as pulumi from "@pulumi/pulumi";
import * as aws from "@pulumi/aws";

const role = new aws.iam.Role("role", { assumeRolePolicy: "{}" });
const fn = new aws.lambda.Function("fn", {
  runtime: aws.lambda.Runtime.NodeJS20dX,
  code: new pulumi.asset.FileArchive("./lambda"),
  handler: "index.handler",
  role: role.arn,
  environment: { variables: { HANDLER: "envctrl.handler" } },
});
const fn2 = new aws.lambda.Function("fn2", {
  runtime: "python3.12",
  code: new pulumi.asset.AssetArchive({
    ".": new pulumi.asset.FileArchive("./pyfunc"),
  }),
  handler: "app.handler",
  role: role.arn,
});
const worker = new aws.lambda.Function("worker", {
  runtime: "nodejs20.x",
  code: new pulumi.asset.FileArchive("./lambda"),
  handler: "worker.handler",
  role: role.arn,
});
const inline = new aws.lambda.Function("inline", {
  runtime: "nodejs20.x",
  code: new pulumi.asset.AssetArchive({
    "index.js": new pulumi.asset.StringAsset("exports.handler = async () => {};"),
  }),
  handler: "index.handler",
  role: role.arn,
});
const s3fn = new aws.lambda.Function("s3fn", {
  runtime: "nodejs20.x",
  s3Bucket: "bucket",
  s3Key: "key.zip",
  handler: "s3ctrl.handler",
  role: role.arn,
});
const plain = { handler: "plainctrl.handler", code: "./lambda" };
// const commented = new aws.lambda.Function("c", { handler: "commentctrl.handler", code: new pulumi.asset.FileArchive("./lambda") });
export const fnName = fn.name;
export const plainOut = plain;
