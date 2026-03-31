const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }  // allow your frontend domain
});

// Serve the static HTML file (we'll modify the original)
app.use(express.static('public'));

// Game state: roomId -> { players: { socketId: { side, ready }, ... }, battleLock }
const rooms = new Map();

io.on('connection', (socket) => {
  console.log(`User ${socket.id} connected`);

  // Player wants to join or create a room
  socket.on('joinGame', (roomId) => {
    let room = rooms.get(roomId);
    if (!room) {
      // Create new room
      room = {
        players: new Map(),
        battleLock: false,
        pendingRetryTimeout: null
      };
      rooms.set(roomId, room);
    }

    const players = room.players;
    if (players.size >= 2) {
      socket.emit('errorMsg', 'Room is full');
      return;
    }

    const side = players.size === 0 ? 'player1' : 'player2';
    players.set(socket.id, { side, socketId: socket.id });
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.side = side;

    // Notify the client which side they are
    socket.emit('assignSide', side);

    // If both players are now present, start the game
    if (players.size === 2) {
      io.to(roomId).emit('gameReady', {
        message: 'Both players joined! Click ATTACK to duel.'
      });
    } else {
      socket.emit('waitingForPlayer', 'Waiting for opponent...');
    }
  });

  // Handle attack request from a client
  socket.on('attack', () => {
    const roomId = socket.data.roomId;
    const room = rooms.get(roomId);
    if (!room) return;

    // Prevent overlapping battles (if a battle is already in progress)
    if (room.battleLock) {
      socket.emit('errorMsg', 'Battle already in progress, wait...');
      return;
    }

    // Make sure both players are present
    if (room.players.size !== 2) {
      socket.emit('errorMsg', 'Need two players to start battle');
      return;
    }

    // Lock the battle
    room.battleLock = true;

    // Clear any old tie retry timeout
    if (room.pendingRetryTimeout) {
      clearTimeout(room.pendingRetryTimeout);
      room.pendingRetryTimeout = null;
    }

    // Tell both clients that battle has started (disable their buttons)
    io.to(roomId).emit('battleStart');

    // Start the battle sequence (may involve multiple rounds on ties)
    performBattleRound(roomId, room);
  });

  // Helper: one battle round (generate numbers, compare, decide winner or tie)
  function performBattleRound(roomId, room) {
    const player1Num = Math.floor(Math.random() * 10) + 1;
    const player2Num = Math.floor(Math.random() * 10) + 1;

    // Send the revealed cards to both players
    io.to(roomId).emit('revealCards', {
      player1: player1Num,
      player2: player2Num
    });

    // Determine outcome
    if (player1Num > player2Num) {
      // Player 1 wins
      io.to(roomId).emit('battleResult', {
        winner: 'player1',
        message: `🔥 PLAYER 1 WINS! (${player1Num} vs ${player2Num}) 🔥`,
        p1: player1Num,
        p2: player2Num
      });
      endBattle(roomId, room);
    } 
    else if (player2Num > player1Num) {
      // Player 2 wins
      io.to(roomId).emit('battleResult', {
        winner: 'player2',
        message: `💀 PLAYER 2 WINS! (${player1Num} vs ${player2Num}) 💀`,
        p1: player1Num,
        p2: player2Num
      });
      endBattle(roomId, room);
    } 
    else {
      // TIE – show tie message and schedule a retry
      io.to(roomId).emit('tieOccurred', {
        message: `⚖️ TIE! ${player1Num} = ${player2Num} ⚖️<br>Re‑attacking automatically...`,
        p1: player1Num,
        p2: player2Num
      });

      // Schedule next round after short delay (0.8 sec)
      room.pendingRetryTimeout = setTimeout(() => {
        if (rooms.has(roomId) && room.battleLock) {
          performBattleRound(roomId, room);
        }
        room.pendingRetryTimeout = null;
      }, 800);
    }
  }

  function endBattle(roomId, room) {
    room.battleLock = false;
    if (room.pendingRetryTimeout) {
      clearTimeout(room.pendingRetryTimeout);
      room.pendingRetryTimeout = null;
    }
    // Tell clients to re-enable attack button
    io.to(roomId).emit('battleEnd');
  }

  // Handle disconnection
  socket.on('disconnect', () => {
    const roomId = socket.data.roomId;
    if (roomId && rooms.has(roomId)) {
      const room = rooms.get(roomId);
      room.players.delete(socket.id);
      if (room.players.size === 0) {
        // Clean up empty room
        if (room.pendingRetryTimeout) clearTimeout(room.pendingRetryTimeout);
        rooms.delete(roomId);
      } else {
        // Notify remaining player that opponent left
        io.to(roomId).emit('opponentLeft', 'Opponent disconnected. Waiting for new player...');
        // Reset battle lock
        room.battleLock = false;
        if (room.pendingRetryTimeout) clearTimeout(room.pendingRetryTimeout);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});