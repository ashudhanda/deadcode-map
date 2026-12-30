import { Controller } from '@nestjs/common';
import { MessagePattern, EventPattern } from '@nestjs/microservices';

@Controller()
export class MathController {
  @MessagePattern('sum')
  accumulate(data: any) { return data; }

  @EventPattern('user_created')
  handleUserCreated(data: any) {}
}
