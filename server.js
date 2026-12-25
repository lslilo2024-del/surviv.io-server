const http = require("http");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Surviv.io Christmas Multiplayer Rooms Server Online");
});

const wss = new WebSocket.Server({ server });
const rooms = {};

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return rooms[code] ? generateRoomCode() : code;
}

function sanitizeName(rawName, fallbackId) {
  const clean = String(rawName || "").replace(/[^\w\s\-!.]/g, "").trim().slice(0, 16);
  return clean || ("Player " + fallbackId.slice(0, 4).toUpperCase());
}

function broadcastToRoom(roomCode, payload, excludeId) {
  const room = rooms[roomCode];
  if (!room) return;
  const msg = JSON.stringify(payload);
  for (const id in room.clients) {
    if (id !== excludeId && room.clients[id].readyState === WebSocket.OPEN) {
      room.clients[id].send(msg);
    }
  }
}

wss.on("connection", ws => {
  const playerId = Math.random().toString(36).substring(2, 10);
  let joinedRoom = null;

  function removePlayerFromRoom() {
    if (!joinedRoom || !rooms[joinedRoom]) return;
    const room = rooms[joinedRoom];
    delete room.players[playerId];
    delete room.clients[playerId];
    broadcastToRoom(joinedRoom, { type: "playerLeft", id: playerId }, playerId);
    if (Object.keys(room.clients).length === 0) {
      delete rooms[joinedRoom];
    }
    joinedRoom = null;
  }

  ws.on("message", raw => {
    let data;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      return;
    }

    if (data.type === "createRoom") {
      removePlayerFromRoom();
      const roomCode = generateRoomCode();
      const seed = Math.floor(Math.random() * 2000000000) + 1;
      rooms[roomCode] = { seed: seed, players: {}, clients: {} };
      joinedRoom = roomCode;
      const newPlayer = {
        id: playerId,
        name: sanitizeName(data.name, playerId),
        x: 5400, y: 5400, angle: 0,
        skin: data.skin || "default",
        fistItem: data.fistItem || "none",
        weapon: "fists", layer: "surface",
        hp: 200, armor: 0, invisTimer: 0
      };
      rooms[roomCode].players[playerId] = newPlayer;
      rooms[roomCode].clients[playerId] = ws;

      ws.send(JSON.stringify({
        type: "roomCreated", id: playerId, roomCode: roomCode,
        seed: seed, players: rooms[roomCode].players
      }));
    } else if (data.type === "joinRoom") {
      const code = String(data.roomCode || "").trim().toUpperCase();
      const room = rooms[code];
      if (!room) {
        ws.send(JSON.stringify({ type: "roomError", message: "Room '" + code + "' not found!" }));
        return;
      }
      removePlayerFromRoom();
      joinedRoom = code;
      const newPlayer = {
        id: playerId,
        name: sanitizeName(data.name, playerId),
        x: 5400, y: 5400, angle: 0,
        skin: data.skin || "default",
        fistItem: data.fistItem || "none",
        weapon: "fists", layer: "surface",
        hp: 200, armor: 0, invisTimer: 0
      };
      room.players[playerId] = newPlayer;
      room.clients[playerId] = ws;

      ws.send(JSON.stringify({
        type: "roomJoined", id: playerId, roomCode: code,
        seed: room.seed, players: room.players
      }));
      broadcastToRoom(code, { type: "playerJoined", player: newPlayer }, playerId);
    } else if (data.type === "update" && joinedRoom && rooms[joinedRoom]) {
      const p = rooms[joinedRoom].players[playerId];
      if (p) {
        p.name = sanitizeName(data.name, playerId);
        p.x = data.x; p.y = data.y; p.angle = data.angle;
        p.skin = data.skin || p.skin;
        p.fistItem = data.fistItem || p.fistItem;
        p.weapon = data.weapon || p.weapon;
        p.layer = data.layer || "surface";
        p.hp = data.hp; p.armor = data.armor || 0;
        p.invisTimer = data.invisTimer || 0;
        broadcastToRoom(joinedRoom, { type: "playerMoved", player: p }, playerId);
      }
    } else if (data.type === "shoot" && joinedRoom && rooms[joinedRoom]) {
      broadcastToRoom(joinedRoom, {
        type: "playerShot", id: playerId,
        x: data.x, y: data.y, angle: data.angle,
        weapon: data.weapon, layer: data.layer || "surface"
      }, playerId);
    } else if (data.type === "hitPlayer" && joinedRoom && rooms[joinedRoom]) {
      const targetWs = rooms[joinedRoom].clients[data.targetId];
      if (targetWs && targetWs.readyState === WebSocket.OPEN) {
        targetWs.send(JSON.stringify({
          type: "playerDamaged",
          attackerId: playerId,
          attackerName: (rooms[joinedRoom].players[playerId] && rooms[joinedRoom].players[playerId].name) || ("Player " + playerId.slice(0, 4).toUpperCase()),
          damage: Number(data.damage) || 0,
          effect: data.effect || null,
          weaponName: data.weaponName || "Weapon",
          isBullet: !!data.isBullet,
          knockbackAngle: data.knockbackAngle
        }));
      }
    } else if (data.type === "pvpEliminated" && joinedRoom && rooms[joinedRoom]) {
      broadcastToRoom(joinedRoom, {
        type: "pvpKillAnnounce",
        killerId: data.killerId,
        killerName: data.killerName || "Player",
        victimId: playerId,
        victimName: (rooms[joinedRoom].players[playerId] && rooms[joinedRoom].players[playerId].name) || ("Player " + playerId.slice(0, 4).toUpperCase()),
        weaponName: data.weaponName || "Weapon"
      }, null);
    } else if (data.type === "leaveRoom") {
      removePlayerFromRoom();
    }
  });

  ws.on("close", removePlayerFromRoom);
  ws.on("error", removePlayerFromRoom);
});

server.listen(PORT, () => {
  console.log("Multiplayer Rooms Server listening on port " + PORT);
});
