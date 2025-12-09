const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const GameManager = require('./gameManager');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
  // Enable WebSocket fallbacks
  transports: ['websocket', 'polling'],
});

const gameManager = new GameManager();

// Serve static files
app.use(express.static('../public'));
app.use(express.json());

// Game state API (optional)
app.get('/api/game/:roomCode', (req, res) => {
  const game = gameManager.getGame(req.params.roomCode);
  res.json(game ? game.getState() : { error: 'Game not found' });
});

// Socket.IO connection handling
io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  // Host creates a new game (host does not play)
  socket.on('create-game', ({ playerName, gameName }) => {
    const roomCode = gameManager.createGame(gameName, socket.id, playerName);

    socket.join(roomCode);
    socket.emit('game-created', {
      roomCode,
      gameState: gameManager.getGame(roomCode).getState(),
    });

    console.log(`Game created: ${roomCode} by host ${playerName}`);
  });

  // Player joins existing game
  socket.on('join-game', ({ roomCode, playerName }) => {
    const game = gameManager.getGame(roomCode);

    if (!game) {
      socket.emit('error', { message: 'Game not found' });
      return;
    }

    if (game.players.length >= 8) {
      // Max players
      socket.emit('error', { message: 'Game is full' });
      return;
    }

    const player = gameManager.addPlayer(roomCode, playerName, socket.id);
    socket.join(roomCode);

    // Notify the joiner
    socket.emit('joined-game', {
      playerId: player.id,
      gameState: game.getState(),
    });

    // Notify everyone in the room
    io.to(roomCode).emit('player-joined', {
      player,
      gameState: game.getState(),
    });
  });

  // Player submits answer
  socket.on('submit-answer', ({ roomCode, playerId, promptId, answer }) => {
    const game = gameManager.getGame(roomCode);
    if (!game) return;

    game.submitAnswer(playerId, promptId, answer);

    // Broadcast to all players that someone answered
    io.to(roomCode).emit('answer-submitted', {
      playerId,
      answersRemaining: game.getRemainingAnswers(),
    });

    // If all answers are in, start voting
    if (game.allAnswersSubmitted()) {
      const pairs = game.createAnswerPairs();
      io.to(roomCode).emit('start-voting', { pairs });
    }
  });

  // Player submits vote
  socket.on('submit-vote', ({ roomCode, playerId, voteId }) => {
    const game = gameManager.getGame(roomCode);
    if (!game) return;

    game.submitVote(playerId, voteId);

    io.to(roomCode).emit('vote-submitted', {
      playerId,
      votesRemaining: game.getRemainingVotes(),
    });

    // If all votes are in, calculate results
    if (game.allVotesSubmitted()) {
      const results = game.calculateResults();
      io.to(roomCode).emit('show-results', { results });

      // After 5 seconds, start next round
      setTimeout(() => {
        if (game.startNextRound()) {
          io.to(roomCode).emit('next-round', {
            round: game.round,
            maxRounds: game.maxRounds,
            prompts: game.getCurrentPrompts(),
          });
        } else {
          io.to(roomCode).emit('game-over', {
            finalScores: game.getFinalScores(),
          });
        }
      }, 5000);
    }
  });

  // First player (leader) starts the game once enough players have joined
  socket.on('start-game', ({ roomCode }) => {
    const game = gameManager.getGame(roomCode);
    if (!game) return;

    const playerInfo = gameManager.getPlayerInfo(socket.id);
    if (!playerInfo || playerInfo.roomCode !== roomCode) return;

    // Only the leader can start the game
    if (playerInfo.playerId !== game.leaderId) {
      socket.emit('error', { message: 'Only the first player to join can start the game.' });
      return;
    }

    // Require at least 3 players (not counting host)
    if (game.players.length < 3) {
      socket.emit('error', { message: 'At least 3 players are required to start the game.' });
      return;
    }

    game.startGame();
    io.to(roomCode).emit('game-started', {
      round: game.round,
      maxRounds: game.maxRounds,
      prompts: game.getCurrentPrompts(),
    });
  });

  // Handle disconnection
  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
    gameManager.handleDisconnect(socket.id);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
