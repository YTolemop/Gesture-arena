import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { io, Socket } from "socket.io-client";
import { RoomManager } from "../apps/server/rooms.js";
import { GameCore } from "../packages/game-core/core.js";
import { BY_ID, DEFAULT_LOADOUT } from "../packages/game-core/skills.js";

test("energy reports own qi, imbalance and the costs of the chosen loadout", () => {
  const loadout = { ...DEFAULT_LOADOUT, attack: "bomb" };
  const core = new GameCore("PVP", [loadout, DEFAULT_LOADOUT]);
  const e = core.energy(0);
  assert.equal(e.qi, 6);
  assert.equal(e.max, 6);
  assert.equal(e.infinite, false);
  assert.deepEqual(e.costs, {
    JUMP: 0,
    NORMAL_ATTACK: 0,
    ATTACK_SKILL: BY_ID.bomb.cost,
    DEFENSE_SKILL: BY_ID[DEFAULT_LOADOUT.defense].cost,
    CONTROL_SKILL: BY_ID[DEFAULT_LOADOUT.control].cost,
    ULTIMATE: BY_ID[DEFAULT_LOADOUT.ultimate].cost,
  });
  assert.equal(core.energy(1).costs.ATTACK_SKILL, BY_ID[DEFAULT_LOADOUT.attack].cost);
  core.spend(core.actors[0], 720);
  assert.equal(core.energy(0).qi, 0);
  assert.equal(core.energy(0).imbalance, true);
  assert.equal(new GameCore("PRACTICE", undefined, { infiniteQi: true }).energy(0).infinite, true);
  assert.equal(new GameCore("PRACTICE", undefined, { infiniteQi: true }).energy(1).infinite, false);
});

test("paired controller receives controller:energy only while playing", async () => {
  const http = createServer(), server = new Server(http);
  const manager = new RoomManager(server, {} as any);
  server.of("/arena").on("connection", s => manager.attachArena(s));
  server.of("/controller").on("connection", s => manager.attachController(s));
  await new Promise<void>(resolve => http.listen(0, "127.0.0.1", resolve));
  const clients: Socket[] = [];
  const connect = async (ns: string) => {
    const socket = io(`http://127.0.0.1:${(http.address() as any).port}/${ns}`, { transports: ["websocket"], forceNew: true });
    clients.push(socket);
    await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("connect_error", reject); });
    return socket;
  };
  const request = (s: Socket, event: string, data: any = {}) => new Promise<any>((resolve, reject) =>
    s.timeout(2000).emit(event, { requestId: crypto.randomUUID(), ...data }, (err: any, result: any) =>
      err ? reject(err) : result.ok ? resolve(result) : reject(new Error(result.errorCode))));
  const settle = () => new Promise(resolve => setTimeout(resolve, 50));
  try {
    const browser = await connect("arena");
    const auth = await request(browser, "room:create", { nickname: "test" });
    const { pairCode } = await request(browser, "controller:code");
    const controller = await connect("controller");
    const pair = await request(controller, "controller:pair", { protocolVersion: 1, roomCode: auth.roomCode,
      pairCode, source: "recognizer", algorithms: { normalization: true, knn: true } });
    const received: any[] = [];
    controller.on("controller:energy", value => received.push(value));
    const room = manager.rooms.get(auth.roomCode)!;
    room.core = new GameCore("PRACTICE", [DEFAULT_LOADOUT, DEFAULT_LOADOUT]);
    manager.publish(room);
    await settle();
    assert.equal(received.length, 0);
    room.phase = "PLAYING";
    room.core.spend(room.core.actors[0], 300);
    manager.publish(room);
    await settle();
    assert.equal(received.length, 1);
    assert.equal(received[0].protocolVersion, 1);
    assert.equal(received[0].generation, pair.generation);
    assert.equal(received[0].matchId, room.matchId);
    assert.equal(received[0].qi, 3.5);
    assert.equal(received[0].costs.ULTIMATE, BY_ID[DEFAULT_LOADOUT.ultimate].cost);
  } finally {
    clients.forEach(s => s.disconnect());
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
