const http = require("http");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Multiplayer WebSocket Server is Online!");
});

const wss = new WebSocket.Server({ server });

const players = {};
let nextPlayerId = 1;

wss.on("connection", (ws) => {
  const playerId = "player_" + nextPlayerId++;
  
  players[playerId] = {
    id: playerId,
    x: 1000,
    y: 1000,
    angle: 0,
    skin: "default",
    hp: 200
  };

  console.log(`${playerId} connected. Total players: ${Object.keys(players).length}`);

  ws.send(JSON.stringify({
    type: "init",
    id: playerId,
    players: players
  }));

  broadcast({
    type: "playerJoined",
    player: players[playerId]
  }, ws);

  ws.on("message", (rawMessage) => {
    try {
      const data = JSON.parse(rawMessage);

      if (data.type === "update" && players[playerId]) {
        players[playerId].x = data.x;
        players[playerId].y = data.y;
        players[playerId].angle = data.angle;
        if (data.skin) players[playerId].skin = data.skin;
        if (data.hp !== undefined) players[playerId].hp = data.hp;

        broadcast({
          type: "playerMoved",
          player: players[playerId]
        }, ws);
      }

      if (data.type === "shoot") {
        broadcast({
          type: "playerShot",
          id: playerId,
          x: data.x,
          y: data.y,
          angle: data.angle,
          weapon: data.weapon
        }, ws);
      }
    } catch (err) {
      console.error("Invalid message received:", err);
    }
  });

  ws.on("close", () => {
    console.log(`${playerId} disconnected.`);
    delete players[playerId];
    broadcast({
      type: "playerLeft",
      id: playerId
    });
  });
});

function broadcast(data, excludeWs = null) {
  const msg = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  });
}

server.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
