import {readFileSync} from 'node:fs';
import {connect} from 'node:tls';

// TLS handshake with the relay as a client controller does it: TLS 1.3, certificate checked against the host name
export function relayHandshake(port: number, host: string, caFile: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: '127.0.0.1',
      port,
      servername: host,
      ca: readFileSync(caFile),
      minVersion: 'TLSv1.3',
    }, () => {
      socket.end();
      resolve();
    });
    socket.setTimeout(10_000, () => socket.destroy(new Error(`no TLS handshake with the relay on port ${port} within 10 s`)));
    socket.on('error', reject);
  });
}
