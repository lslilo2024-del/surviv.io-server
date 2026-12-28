const http = require("http");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("SURVIVAL.IO Multiplayer Relay Online");
});

const wss = new WebSocket.Server({ server });
const rooms = new Map();

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? generateRoomCode() : code;
}

function broadcast(room, msgString, excludeWs = null) {
  for (const client of room.clients) {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
      client.send(msgString);
    }
  }
}

wss.on("connection", (ws) => {
  ws.playerId = "p_" + Math.random().toString(36).slice(2, 10);
  ws.roomCode = null;

  ws.on("message", (raw) => {
    let data;
    try { data = JSON.parse(raw); } catch { return; }

    if (data.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }

    if (data.type === "createRoom") {
      const code = generateRoomCode();
      const seed = Math.floor(Math.random() * 2147483640) + 1;
      const isCampers = Boolean(data.isCampers);
      const spawnCoord = isCampers ? 1350 : 5400;
      const playerObj = {
        id: ws.playerId,
        name: String(data.name || "Survivor").slice(0, 16),
        x: spawnCoord, y: spawnCoord, angle: 0,
        skin: data.skin || "default",
        fistItem: data.fistItem || "none",
        weapon: "fists", layer: "surface", hp: 200, armor: 0, invisTimer: 0
      };
      const room = {
        code,
        seed,
        isCampers,
        hostId: ws.playerId,
        clients: new Set([ws]),
        players: { [ws.playerId]: playerObj },
        brokenCrates: [],
        brokenNodes: [],
        structures: [],
        spawnedLoot: [],
        pickedLoot: [],
        zoneState: null
      };
      rooms.set(code, room);
      ws.roomCode = code;
      ws.send(JSON.stringify({
        type: "roomCreated",
        id: ws.playerId,
        hostId: room.hostId,
        roomCode: code,
        seed,
        isCampers: room.isCampers,
        players: room.players
      }));
      return;
    }

    if (data.type === "joinRoom") {
      const code = String(data.roomCode || "").trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        ws.send(JSON.stringify({ type: "roomError", message: "Room " + code + " does not exist." }));
        return;
      }
      ws.roomCode = code;
      room.clients.add(ws);
      if (!room.players[room.hostId]) {
        room.hostId = ws.playerId;
      }
      const spawnCoord = room.isCampers ? 1350 : 5400;
      const playerObj = {
        id: ws.playerId,
        name: String(data.name || "Survivor").slice(0, 16),
        x: spawnCoord, y: spawnCoord, angle: 0,
        skin: data.skin || "default",
        fistItem: data.fistItem || "none",
        weapon: "fists", layer: "surface", hp: 200, armor: 0, invisTimer: 0
      };
      room.players[ws.playerId] = playerObj;

      ws.send(JSON.stringify({
        type: "roomJoined",
        id: ws.playerId,
        hostId: room.hostId,
        roomCode: code,
        seed: room.seed,
        isCampers: Boolean(room.isCampers),
        players: room.players,
        brokenCrates: room.brokenCrates,
        brokenNodes: room.brokenNodes,
        structures: room.structures,
        spawnedLoot: room.spawnedLoot,
        pickedLoot: room.pickedLoot,
        zoneState: room.zoneState
      }));
      broadcast(room, JSON.stringify({ type: "playerJoined", player: playerObj }), ws);
      return;
    }

    const room = rooms.get(ws.roomCode || String(data.roomCode || "").trim().toUpperCase());
    if (!room) return;

    if (data.type === "update") {
      const p = room.players[ws.playerId];
      if (p) {
        Object.assign(p, {
          name: data.name ?? p.name,
          x: data.x ?? p.x,
          y: data.y ?? p.y,
          angle: data.angle ?? p.angle,
          skin: data.skin ?? p.skin,
          fistItem: data.fistItem ?? p.fistItem,
          weapon: data.weapon ?? p.weapon,
          layer: data.layer ?? p.layer,
          hp: data.hp ?? p.hp,
          armor: data.armor ?? p.armor,
          invisTimer: data.invisTimer ?? p.invisTimer
        });
        broadcast(room, JSON.stringify({ type: "playerMoved", player: p }), ws);
      }
    } else if (data.type === "shoot") {
      broadcast(room, JSON.stringify({ ...data, id: ws.playerId }), ws);
    } else if (data.type === "botsSync" && ws.playerId === room.hostId) {
      broadcast(room, JSON.stringify({ type: "botsSync", bots: data.bots }), ws);
    } else if (data.type === "hitBot") {
      const attacker = room.players[ws.playerId];
      for (const client of room.clients) {
        if (client.playerId === room.hostId && client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({
            type: "hitBot",
            attackerId: ws.playerId,
            attackerName: attacker ? attacker.name : "Player",
            botUid: data.botUid,
            damage: data.damage,
            effect: data.effect,
            weaponName: data.weaponName,
            knockbackAngle: data.knockbackAngle
          }));
          break;
        }
      }
    } else if (data.type === "crateBroken") {
      room.brokenCrates.push({ x: data.x, y: data.y, layer: data.layer, lootType: data.lootType });
      broadcast(room, JSON.stringify({ ...data, id: ws.playerId }), ws);
    } else if (data.type === "nodeBroken") {
      room.brokenNodes.push({ kind: data.kind, x: data.x, y: data.y });
      broadcast(room, JSON.stringify({ ...data, id: ws.playerId }), ws);
    } else if (data.type === "placeStructure") {
      if (data.structure) room.structures.push(data.structure);
      broadcast(room, JSON.stringify({ ...data, id: ws.playerId }), ws);
    } else if (data.type === "destroyStructure") {
      room.structures = room.structures.filter(s => s.uid !== data.uid);
      broadcast(room, JSON.stringify({ ...data, id: ws.playerId }), ws);
    } else if (data.type === "lootSpawned") {
      room.spawnedLoot.push({ x: data.x, y: data.y, layer: data.layer, lootType: data.lootType });
      broadcast(room, JSON.stringify({ ...data, id: ws.playerId }), ws);
    } else if (data.type === "lootPicked") {
      room.pickedLoot.push({ x: data.x, y: data.y, layer: data.layer });
      broadcast(room, JSON.stringify({ ...data, id: ws.playerId }), ws);
    } else if (data.type === "zoneSync" && ws.playerId === room.hostId) {
      room.zoneState = {
        phase: data.phase,
        state: data.state,
        timer: data.timer,
        radius: data.radius,
        startRadius: data.startRadius,
        targetRadius: data.targetRadius
      };
      broadcast(room, JSON.stringify({ type: "zoneSync", ...room.zoneState }), ws);
    } else if (data.type === "placePresent") {
      broadcast(room, JSON.stringify({ ...data, id: ws.playerId }), ws);
    } else if (data.type === "hitPlayer") {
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
      const victim = room.players[ws.playerId];
      if (victim) victim.hp = 0;
      broadcast(room, JSON.stringify({
        type: "pvpKillAnnounce",
        killerId: data.killerId,
        killerName: data.killerName,
        victimName: victim ? victim.name : "Player",
        weaponName: data.weaponName
      }));
    } else if (data.type === "leaveRoom") {
      cleanupClientFromRoom(ws);
    }
  });

  ws.on("close", () => cleanupClientFromRoom(ws));
});

function cleanupClientFromRoom(ws) {
  const room = rooms.get(ws.roomCode);
  if (!room) return;
  room.clients.delete(ws);
  delete room.players[ws.playerId];
  ws.roomCode = null;
  if (room.clients.size === 0) {
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === ws.playerId) {
    const nextHost = room.clients.values().next().value;
    room.hostId = nextHost.playerId;
  }
  broadcast(room, JSON.stringify({ type: "playerLeft", id: ws.playerId, newHostId: room.hostId }));
}

server.listen(PORT, () => console.log("Listening on port " + PORT));
