import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { OnEvent } from '@nestjs/event-emitter';

@Injectable()
export class TasksService {
  @Cron('0 * * * * *')
  tick() {}

  @OnEvent('order.created')
  handleOrderCreated(payload: any) {}

  helper() { return 1; }
}
