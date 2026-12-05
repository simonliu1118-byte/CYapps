import { DurableObject } from "cloudflare:workers";

const sessionLifetime = 30 * 60_000;
const changeMessage = "allowances-changed";

export class AllowanceNotificationRoom extends DurableObject {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response(null, { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(Date.now() + sessionLifetime);
    return new Response(null, { status: 101, webSocket: client });
  }

  changed(): void {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        const expires: unknown = socket.deserializeAttachment();
        if (typeof expires !== "number" || expires <= Date.now()) socket.close(1008, "Resubscribe");
        else socket.send(changeMessage);
      } catch {
        // Another device closing does not interrupt delivery to this room.
      }
    }
  }

  webSocketMessage(socket: WebSocket): void {
    socket.close(1008, "Receive only");
  }

  webSocketClose(socket: WebSocket): void {
    socket.close();
  }
}
