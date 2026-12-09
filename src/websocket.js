import { EventEmitter } from 'events';
import { createHash } from 'crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let header;
  if (body.length < 126) {
    header = Buffer.from([opcode, body.length]);
  } else if (body.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = opcode;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([header, body]);
}

/**
 * Minimal Twilio Media Streams socket. Matches the slice of the ws API this app uses.
 */
export function acceptWebSocket(request, socket) {
  const key = request.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return null;
  }
  const accept = createHash('sha1').update(String(key) + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  if (socket.setNoDelay) socket.setNoDelay(true);

  const emitter = new EventEmitter();
  const ws = {
    readyState: 1,
    send(data) {
      if (ws.readyState !== 1) return;
      socket.write(encodeFrame(0x81, Buffer.from(String(data))));
    },
    close() {
      if (ws.readyState !== 1) return;
      ws.readyState = 3;
      socket.end(encodeFrame(0x88, Buffer.alloc(0)));
    },
    on(event, fn) {
      emitter.on(event, fn);
    },
  };

  let buffer = Buffer.alloc(0);
  const fail = () => {
    if (ws.readyState === 3) return;
    ws.readyState = 3;
    emitter.emit('close');
  };

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLength = masked ? 4 : 0;
      if (buffer.length < offset + maskLength + length) return;
      let payload = buffer.subarray(offset + maskLength, offset + maskLength + length);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(payload.length);
        for (let i = 0; i < payload.length; i += 1) unmasked[i] = payload[i] ^ mask[i % 4];
        payload = unmasked;
      } else {
        payload = Buffer.from(payload);
      }
      buffer = buffer.subarray(offset + maskLength + length);
      if (opcode === 0x8) {
        fail();
        socket.end();
        return;
      }
      if (opcode === 0x9) {
        socket.write(encodeFrame(0x8a, payload));
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        emitter.emit('message', payload);
      }
    }
  });
  socket.on('close', fail);
  socket.on('error', fail);
  return ws;
}
