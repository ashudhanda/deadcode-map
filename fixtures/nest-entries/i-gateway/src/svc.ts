import { WebSocketGateway, SubscribeMessage } from '@nestjs/websockets';

@WebSocketGateway()
export class EventsGateway {
  @SubscribeMessage('ping')
  handlePing() { return 'pong'; }

  afterInit(server: any) {}

  handleConnection(client: any) {}

  handleDisconnect(client: any) {}

  helper() { return 1; }
}
