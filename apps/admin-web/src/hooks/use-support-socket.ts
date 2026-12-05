import { ApplicationError } from '@pkg/shared/common';
import { useSocket } from '@pkg/web-core/hooks';
import { useRef } from 'react';
import { io } from 'socket.io-client';

import { authControllerSocketTokenV1 } from '~/.generated/api/endpoints/auth/auth';

const openSupportRooms = new Set<string>();

export function openSupportChat(roomId: string): void {
  openSupportRooms.add(roomId);
}

export function closeSupportChat(roomId: string): void {
  openSupportRooms.delete(roomId);
}

export function isSupportChatOpen(roomId: string): boolean {
  return openSupportRooms.has(roomId);
}

function joinSupportRoom(socket: ReturnType<typeof io>, roomId: string, onJoined: () => void): void {
  socket.emit('support.join', { roomId }, (joinedRoomId: string | null) => {
    if (joinedRoomId) onJoined();
  });
}

export function useSupportSocket(roomId: string | null, enabled: boolean, onEvent: (event: string) => void): void {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const socketStateRef = useRef<{ ticketRequestFailed: boolean, retryTicketRequest: boolean, disposed: boolean } | null>(null);

  useSocket({
    enabled: enabled && roomId !== null,
    connectionKey: roomId,
    createSocket: () => {
      const state = { ticketRequestFailed: false, retryTicketRequest: true, disposed: false };
      socketStateRef.current = state;
      return io('/support', {
        path: '/api/v1/socket.io',
        withCredentials: true,
        // The same-origin BFF forwards HTTP requests, not WebSocket upgrades.
        transports: ['polling'],
        autoConnect: false,
        auth: (callback) => {
          state.ticketRequestFailed = false;
          state.retryTicketRequest = true;
          void authControllerSocketTokenV1({ timeout: 10_000 })
            .then((data) => {
              if (!state.disposed) callback({ socketToken: data.socketToken });
            })
            .catch((error: unknown) => {
              if (state.disposed) return;
              state.ticketRequestFailed = true;
              state.retryTicketRequest = !(error instanceof ApplicationError && (error.status === 401 || error.status === 403));
              callback({});
            });
        },
      });
    },
    setupSocket: (socket) => {
      const state = socketStateRef.current;
      if (!roomId || !state) return;
      let retryTimer: ReturnType<typeof setTimeout> | undefined;
      openSupportChat(roomId);
      const retryAfterTicketFailure = () => {
        socket.disconnect();
        if (state.disposed || !state.retryTicketRequest || retryTimer) return;
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          socket.connect();
        }, 5_000);
      };
      socket.on('connect', () => {
        if (state.disposed) {
          socket.disconnect();
          return;
        }
        if (state.ticketRequestFailed) {
          retryAfterTicketFailure();
          return;
        }
        joinSupportRoom(socket, roomId, () => onEventRef.current('support.connected'));
      });
      socket.on('connect_error', () => {
        if (state.ticketRequestFailed) retryAfterTicketFailure();
      });
      socket.on('disconnect', (reason) => {
        if (!state.disposed && reason === 'io server disconnect') socket.connect();
      });
      socket.on('support.message.created', () => onEventRef.current('support.message.created'));
      socket.on('support.room.status.changed', () => onEventRef.current('support.room.status.changed'));
      return () => {
        state.disposed = true;
        if (retryTimer) clearTimeout(retryTimer);
        closeSupportChat(roomId);
      };
    },
  });
}
