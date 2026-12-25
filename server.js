const http = require("http");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("SURVIVAL.IO Multiplayer Server Running");
});

const wss = new WebSocket.Server({ server });
const rooms = new Map();

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? generateRoomCode() : code;
}

function broadcastToRoom(room, payloadObj, excludeId = null) {
  const msg = JSON.stringify(payloadObj);
  for (const [id, client] of room.clients.entries()) {
    if (id !== excludeId && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(msg);
    }
  }
}

function assignNewHost(room) {
  const nextEntry = room.clients.entries().next().value;
  if (!nextEntry) {
    rooms.delete(room.code);
    return;
  }
  const [newHostId, client] = nextEntry;
  room.hostId = newHostId;
  if (client.ws.readyState === WebSocket.OPEN) {
    client.ws.send(JSON.stringify({ type: "hostAssigned", hostId: newHostId }));
  }
}

wss.on("connection", (ws) => {
  const playerId = Math.random().toString(36).slice(2, 10);
  let activeRoomCode = null;

  ws.on("message", (raw) => {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }

    if (data.type === "createRoom") {
      const code = generateRoomCode();
      const seed = Math.floor(Math.random() * 2000000000) + 1;
      const playerObj = {
        id: playerId,
        name: String(data.name || "Survivor").slice(0, 16),
        skin: data.skin || "default",
        fistItem: data.fistItem || "none",
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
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
        hostId: playerId,
        clients: new Map([[playerId, { ws, player: playerObj }]]),
        destroyedCrates: [],
        destroyedCacti: [],
        removedLoot: [],
        removedCoins: []
      };
      rooms.set(code, room);
      activeRoomCode = code;

      ws.send(JSON.stringify({
        type: "roomCreated",
        id: playerId,
        roomCode: code,
        seed,
        isHost: true,
        players: { [playerId]: playerObj }
      }));
      return;
    }

    if (data.type === "joinRoom") {
      const code = String(data.roomCode || "").trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        ws.send(JSON.stringify({ type: "roomError", message: "Room code not found." }));
        return;
      }
      activeRoomCode = code;
      const playerObj = {
        id: playerId,
        name: String(data.name || "Survivor").slice(0, 16),
        skin: data.skin || "default",
        fistItem: data.fistItem || "none",
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        angle: 0,
        weapon: "fists",
        layer: "surface",
        hp: 200,
        armor: 0,
        invisTimer: 0
      };
      room.clients.set(playerId, { ws, player: playerObj });

      const playersSnapshot = {};
      for (const [id, entry] of room.clients.entries()) {
        playersSnapshot[id] = entry.player;
      }

      ws.send(JSON.stringify({
        type: "roomJoined",
        id: playerId,
        roomCode: code,
        seed: room.seed,
        isHost: room.hostId === playerId,
        players: playersSnapshot,
        worldState: {
          destroyedCrates: room.destroyedCrates,
          destroyedCacti: room.destroyedCacti,
          removedLoot: room.removedLoot,
          removedCoins: room.removedCoins
        }
      }));

      broadcastToRoom(room, { type: "playerJoined", player: playerObj }, playerId);
      return;
    }

    const room = activeRoomCode ? rooms.get(activeRoomCode) : null;
    if (!room) return;
    const senderEntry = room.clients.get(playerId);

    if (data.type === "update" && senderEntry) {
      Object.assign(senderEntry.player, {
        name: data.name || senderEntry.player.name,
        x: data.x,
        y: data.y,
        vx: data.vx || 0,
        vy: data.vy || 0,
        angle: data.angle,
        skin: data.skin,
        fistItem: data.fistItem,
        weapon: data.weapon,
        layer: data.layer,
        hp: data.hp,
        armor: data.armor,
        invisTimer: data.invisTimer || 0
      });
      broadcastToRoom(room, { type: "playerMoved", player: senderEntry.player }, playerId);
    } else if (data.type === "shoot") {
      broadcastToRoom(room, {
        type: "playerShot",
        id: playerId,
        x: data.x,
        y: data.y,
        angle: data.angle,
        weapon: data.weapon,
        layer: data.layer
      }, playerId);
    } else if (data.type === "hitPlayer") {
      const target = room.clients.get(data.targetId);
      if (target && target.ws.readyState === WebSocket.OPEN) {
        target.ws.send(JSON.stringify({
          type: "playerDamaged",
          attackerId: playerId,
          attackerName: senderEntry ? senderEntry.player.name : "Player",
          damage: data.damage,
          effect: data.effect,
          weaponName: data.weaponName,
          isBullet: data.isBullet,
          knockbackAngle: data.knockbackAngle
        }));
      }
    } else if (data.type === "pvpEliminated") {
      broadcastToRoom(room, {
        type: "pvpKillAnnounce",
        killerId: data.killerId,
        killerName: data.killerName,
        victimId: playerId,
        victimName: senderEntry ? senderEntry.player.name : "Player",
        weaponName: data.weaponName
      });
    } else if (data.type === "worldEvent") {
      if (data.event === "crateBroken" && data.uid) {
        if (!room.destroyedCrates.includes(data.uid)) room.destroyedCrates.push(data.uid);
      } else if (data.event === "cactusBroken" && data.uid) {
        if (!room.destroyedCacti.includes(data.uid)) room.destroyedCacti.push(data.uid);
      } else if (data.event === "lootTaken" && data.uid) {
        if (!room.removedLoot.includes(data.uid)) room.removedLoot.push(data.uid);
      } else if (data.event === "coinTaken" && data.uid) {
        if (!room.removedCoins.includes(data.uid)) room.removedCoins.push(data.uid);
      }
      broadcastToRoom(room, { type: "worldEvent", id: playerId, ...data }, playerId);
    } else if (data.type === "zoneSync" && room.hostId === playerId) {
      broadcastToRoom(room, { type: "zoneSync", zone: data.zone }, playerId);
    } else if (data.type === "leaveRoom") {
      room.clients.delete(playerId);
      broadcastToRoom(room, { type: "playerLeft", id: playerId });
      if (room.hostId === playerId) assignNewHost(room);
      activeRoomCode = null;
    }
  });

  ws.on("close", () => {
    if (!activeRoomCode) return;
    const room = rooms.get(activeRoomCode);
    if (!room) return;
    room.clients.delete(playerId);
    broadcastToRoom(room, { type: "playerLeft", id: playerId });
    if (room.hostId === playerId) assignNewHost(room);
  });
});

server.listen(PORT, () => console.log("Server listening on port", PORT));

