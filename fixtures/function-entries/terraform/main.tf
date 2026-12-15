
data "archive_file" "hello" {
  type        = "zip"
  source_file = "${path.module}/lambda/hello.js"
  output_path = "${path.module}/hello.zip"
}
resource "aws_lambda_function" "hello" {
  function_name = "hello"
  filename      = data.archive_file.hello.output_path
  handler       = "hello.handler"
  runtime       = "nodejs20.x"
  environment { variables = { HANDLER = "envctrl.handler" } }
}
data "archive_file" "py" {
  type        = "zip"
  source_dir  = "${path.module}/pyfunc"
  output_path = "${path.module}/py.zip"
}
resource "aws_lambda_function" "py" {
  function_name = "py"
  filename      = data.archive_file.py.output_path
  handler       = "app.run"
  runtime       = "python3.12"
}
module "modfunc" {
  source      = "terraform-aws-modules/lambda/aws"
  function_name = "modfunc"
  handler     = "worker.handler"
  runtime     = "nodejs20.x"
  source_path = "${path.module}/modfunc"
}
resource "aws_lambda_function" "beside" {
  function_name = "beside"
  filename      = "beside.zip"
  handler       = "beside.handler"
  runtime       = "nodejs20.x"
}
resource "aws_lambda_function" "varhandler" {
  function_name = "varhandler"
  filename      = "var.zip"
  handler       = var.handler_name
  runtime       = "nodejs20.x"
}
# handler = "commentctrl.handler"
locals { handler = "localctrl.handler" }
resource "aws_s3_bucket" "b" { bucket = "x" }

locals { local_handler = "localive.handler" }
resource "aws_lambda_function" "localive" {
  function_name = "localive"
  filename      = "localive.zip"
  handler       = local.local_handler
  runtime       = "nodejs20.x"
}
resource "aws_lambda_function" "image" {
  function_name = "image"
  package_type  = "Image"
  image_uri     = "123456789012.dkr.ecr.us-east-1.amazonaws.com/image:latest"
  handler       = "imagectrl.handler"
}
resource "aws_lambda_function" "s3" {
  function_name = "s3"
  s3_bucket     = "bucket"
  s3_key        = "s3ctrl.zip"
  handler       = "s3ctrl.handler"
  runtime       = "nodejs20.x"
}
resource "aws_lambda_function" "userdata" {
  function_name = "userdata"
  filename      = "userdata.zip"
  handler       = "beside.handler"
  runtime       = "nodejs20.x"
  environment { variables = { SCRIPT = <<-EOT
    handler = "heredocctrl.handler"
    EOT
  } }
}
