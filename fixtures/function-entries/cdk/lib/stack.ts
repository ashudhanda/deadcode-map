
import * as path from 'path';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { PythonFunction } from '@aws-cdk/aws-lambda-python-alpha';
export class Stack {
  constructor() {
    new lambda.Function(this, 'Hello', {
      runtime: lambda.Runtime.NODEJS_20_X,
      handler: 'hello.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda')),
    });
    new NodejsFunction(this, 'Api', {
      entry: path.join(__dirname, '../src/api.ts'),
      handler: 'main',
    });
    new PythonFunction(this, 'Py', {
      entry: path.join(__dirname, '../py'),
      index: 'main.py',
      handler: 'run',
      runtime: lambda.Runtime.PYTHON_3_12,
    });
    const props = {
      runtime: lambda.Runtime.NODEJS_20_X,
      handler: 'propslive.handler',
      code: lambda.Code.fromAsset('propsfn'),
    };
    new lambda.Function(this, 'Props', props);
    const ctrl = { handler: 'ctrl.handler' };
    console.log(ctrl);
  }
}
