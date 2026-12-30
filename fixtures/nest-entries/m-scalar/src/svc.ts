import { Scalar, CustomScalar } from '@nestjs/graphql';

@Scalar('Date')
export class DateScalar implements CustomScalar {
  serialize(value: any) { return value; }

  parseValue(value: any) { return value; }

  helper() { return 1; }
}
