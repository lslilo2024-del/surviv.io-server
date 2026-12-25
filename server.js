const http = require("http");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;

// HTTP server with /health endpoint for Render uptime checks
const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("OK");
  }
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("SURVIVAL.IO WebSocket Server Running");
});

const wss = new WebSocket.Server({ server, perMessageDeflate: false });
const rooms = new Map();

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function generateId() {
  return Math.random().toString(36).substring(2, 10);
}

function broadcast(room, payloadStr, excludeWs = null) {
  for (const client of room.clients) {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
      client.send(payloadStr);
    }
  }
}

function removePlayerFromRoom(ws) {
  const code = ws.roomCode;
  if (!code || !rooms.has(code)) return;
  const room = rooms.get(code);
  room.clients.delete(ws);
  delete room.players[ws.playerId];

  if (room.clients.size === 0) {
    rooms.delete(code);
  } else {
    broadcast(room, JSON.stringify({ type: "playerLeft", id: ws.playerId }));
  }
  ws.roomCode = null;
}

// Garbage-collect stale rooms every 5 minutes to prevent Render RAM leaks
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (room.clients.size === 0 || now - room.lastActivity > 30 * 60 * 1000) {
      rooms.delete(code);
    }
  }
}, 5 * 60 * 1000);

wss.on("connection", (ws) => {
  ws.playerId = generateId();
  ws.roomCode = null;
  ws.isAlive = true;

  ws.on("pong", () => { ws.isAlive = true; });

  ws.on("message", (raw) => {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }

    if (data.type === "createRoom") {
      removePlayerFromRoom(ws);
      const code = generateRoomCode();
      const seed = Math.floor(Math.random() * 2147483646) + 1;
      const playerObj = {
        id: ws.playerId,
        name: String(data.name || "Survivor").slice(0, 16),
        skin: data.skin || "default",
        fistItem: data.fistItem || "none",
        x: 5400,
        y: 5400,
        angle: 0,
        weapon: "fists",
        layer: "surface",
        hp: 200,
        armor: 0,
        invisTimer: 0
      };
      const room = {
        code,
        seed,
        clients: new Set([ws]),
        players: { [ws.playerId]: playerObj },
        lastActivity: Date.now()
      };
      rooms.set(code, room);
      ws.roomCode = code;

      ws.send(JSON.stringify({
        type: "roomCreated",
        id: ws.playerId,
        roomCode: code,
        seed,
        players: room.players
      }));
    } else if (data.type === "joinRoom") {
      const code = String(data.roomCode || "").trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        return ws.send(JSON.stringify({ type: "roomError", message: "Room not found." }));
      }
      if (room.clients.size >= 20) {
        return ws.send(JSON.stringify({ type: "roomError", message: "Room is full." }));
      }

      removePlayerFromRoom(ws);
      room.lastActivity = Date.now();
      const playerObj = {
        id: ws.playerId,
        name: String(data.name || "Survivor").slice(0, 16),
        skin: data.skin || "default",
        fistItem: data.fistItem || "none",
        x: 5400,
        y: 5400,
        angle: 0,
        weapon: "fists",
        layer: "surface",
        hp: 200,
        armor: 0,
        invisTimer: 0
      };
      room.clients.add(ws);
      room.players[ws.playerId] = playerObj;
      ws.roomCode = code;

      ws.send(JSON.stringify({
        type: "roomJoined",
        id: ws.playerId,
        roomCode: code,
        seed: room.seed,
        players: room.players
      }));

      broadcast(room, JSON.stringify({ type: "playerJoined", player: playerObj }), ws);
    } else if (data.type === "update") {
      const room = rooms.get(ws.roomCode);
      if (!room || !room.players[ws.playerId]) return;
      room.lastActivity = Date.now();

      const stored = room.players[ws.playerId];
      const delta = { id: ws.playerId };
      let changed = false;

      // Only relay fields that actually changed to minimize Render bandwidth
      const fields = ["name", "x", "y", "angle", "skin", "fistItem", "weapon", "layer", "hp", "armor", "invisTimer"];
      for (const key of fields) {
        if (data[key] !== undefined && data[key] !== stored[key]) {
          stored[key] = data[key];
          delta[key] = data[key];
          changed = true;
        }
      }

      if (changed) {
        broadcast(room, JSON.stringify({ type: "playerMoved", player: delta }), ws);
      }
    } else if (data.type === "shoot") {
      const room = rooms.get(ws.roomCode);
      if (!room) return;
      room.lastActivity = Date.now();
      broadcast(room, JSON.stringify({
        type: "playerShot",
        id: ws.playerId,
        x: data.x,
        y: data.y,
        angle: data.angle,
        weapon: data.weapon,
        layer: data.layer || "surface"
      }), ws);
    } else if (data.type === "placePresent") {
      const room = rooms.get(ws.roomCode);
      if (!room) return;
      broadcast(room, JSON.stringify({
        type: "placePresent",
        id: ws.playerId,
        x: data.x,
        y: data.y,
        layer: data.layer || "surface"
      }), ws);
    } else if (data.type === "hitPlayer") {
      const room = rooms.get(ws.roomCode);
      if (!room) return;
      const attacker = room.players[ws.playerId];
      for (const client of room.clients) {
        if (client.playerId === data.targetId && client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({
            type: "playerDamaged",
            attackerId: ws.playerId,
            attackerName: attacker ? attacker.name : "Player",
            damage: data.damage,
            effect: data.effect,
            weaponName: data.weaponName,
            isBullet: data.isBullet,
            knockbackAngle: data.knockbackAngle
          }));
          break;
        }
      }
    } else if (data.type === "pvpEliminated") {
      const room = rooms.get(ws.roomCode);
      if (!room) return;
      const victim = room.players[ws.playerId];
      broadcast(room, JSON.stringify({
        type: "pvpKillAnnounce",
        killerId: data.killerId,
        killerName: data.killerName || "Player",
        victimName: victim ? victim.name : "Player",
        weaponName: data.weaponName || "Weapon"
      }));
    } else if (data.type === "leaveRoom") {
      removePlayerFromRoom(ws);
    }
  });

  ws.on("close", () => removePlayerFromRoom(ws));
});

// Keep connections alive on Render's proxy
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`Server listening on port ${PORT}`));
