
import os
from aws_cdk import aws_lambda as lambda_
from aws_cdk.aws_lambda_python_alpha import PythonFunction

class Stack:
    def __init__(self):
        lambda_.Function(self, "Hello",
            runtime=lambda_.Runtime.NODEJS_20_X,
            handler="hello.handler",
            code=lambda_.Code.from_asset(os.path.join(os.path.dirname(__file__), "..", "lambda")))
        PythonFunction(self, "Py",
            entry="py",
            index="main.py",
            handler="run",
            runtime=lambda_.Runtime.PYTHON_3_12)
        ctrl = {"handler": "ctrl.handler"}
        print(ctrl)
