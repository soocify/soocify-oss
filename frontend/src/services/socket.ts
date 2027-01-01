import { io, Socket } from 'socket.io-client';
import { getSession } from './auth';
import { getSocketUrl } from '@/lib/server';

let socket: Socket | null = null;

export function getSocket(): Socket | null {
  return socket;
}

/**
 * Connect (or reuse) the shared realtime socket, authenticating with the current
 * access token. Safe to call repeatedly — it returns the existing connection.
 */
export function connectSocket(): Socket | null {
  if (typeof window === 'undefined') return null;

  const token = getSession();
  if (!token) return null;

  if (socket) {
    // Refresh auth in case the token rotated, and ensure we're connected.
    socket.auth = { token };
    if (!socket.connected) socket.connect();
    return socket;
  }

  socket = io(getSocketUrl(), {
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnection: true,
  });

  return socket;
}

export function disconnectSocket(): void {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
}
