import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createRuntime } from '../../src/runtime';
import { testConfig, testDeck } from '../helpers';

const runtime = createRuntime({ config: testConfig(), deck: testDeck });
const api = request(runtime.app);

afterAll(async () => {
  await runtime.close();
});

describe('meta endpoints', () => {
  it('reports health', async () => {
    const response = await api.get('/api/health').expect(200);
    expect(response.body.status).toBe('ok');
    expect(typeof response.body.uptimeSeconds).toBe('number');
  });

  it('publishes the game configuration', async () => {
    const response = await api.get('/api/config').expect(200);
    expect(response.body).toMatchObject({
      minPlayers: 2,
      maxPlayers: 8,
      targetCards: 10,
      perfectRange: 5,
      closeRange: 15,
      roundSeconds: 45,
      aiEnabled: false,
    });
  });

  it('returns a 404 envelope for unknown paths', async () => {
    const response = await api.get('/api/nope').expect(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });
});

describe('cards endpoints', () => {
  it('lists public cards without misery', async () => {
    const response = await api.get('/api/cards?limit=5').expect(200);
    expect(response.body.items).toHaveLength(5);
    expect(response.body.total).toBe(testDeck.length);
    expect(JSON.stringify(response.body)).not.toContain('misery');
  });

  it('filters by category and paginates', async () => {
    const response = await api.get('/api/cards?limit=2&offset=2').expect(200);
    expect(response.body.items).toHaveLength(2);
    expect(response.body.items[0].id).toBe(testDeck[2]!.id);
  });

  it('rejects invalid pagination', async () => {
    const response = await api.get('/api/cards?limit=500').expect(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('lists categories', async () => {
    const response = await api.get('/api/cards/categories').expect(200);
    expect(response.body.items).toContain('עבודה');
  });
});

describe('rooms', () => {
  it('creates a room and returns a session', async () => {
    const response = await api
      .post('/api/rooms')
      .send({ name: 'דנה', avatar: 'panda' })
      .expect(201);
    expect(response.body.roomCode).toMatch(/^[A-HJ-NP-Z2-9]{5}$/);
    expect(response.body.token).toMatch(/^v1\./);
    expect(response.body.state.phase).toBe('lobby');
    expect(response.body.state.players[0].isHost).toBe(true);
    expect(JSON.stringify(response.body)).not.toContain('usedCardIds');
    expect(JSON.stringify(response.body)).not.toContain('misery');
  });

  it('validates the player name', async () => {
    const response = await api.post('/api/rooms').send({ name: 'א' }).expect(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('joins, exposes public state and hides misery', async () => {
    const host = await api.post('/api/rooms').send({ name: 'דנה' }).expect(201);
    const code = host.body.roomCode as string;

    const guest = await api
      .post(`/api/rooms/${code}/join`)
      .send({ name: 'יוסי', avatar: 'fox' })
      .expect(200);
    expect(guest.body.state.players).toHaveLength(2);

    const snapshot = await api.get(`/api/rooms/${code}`).expect(200);
    expect(JSON.stringify(snapshot.body)).not.toContain('misery');
    expect(snapshot.body.state.round).toBeNull();
  });

  it('rejects a name collision and an unknown room', async () => {
    const host = await api.post('/api/rooms').send({ name: 'דנה' }).expect(201);
    const code = host.body.roomCode as string;

    const duplicate = await api
      .post(`/api/rooms/${code}/join`)
      .send({ name: 'דנה' })
      .expect(409);
    expect(duplicate.body.error.code).toBe('NAME_TAKEN');

    const missing = await api.get('/api/rooms/ZZZZZ').expect(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('starts the game only with host authorization and two players', async () => {
    const host = await api.post('/api/rooms').send({ name: 'דנה' }).expect(201);
    const code = host.body.roomCode as string;

    const unauthorized = await api.post(`/api/rooms/${code}/start`).send({}).expect(401);
    expect(unauthorized.body.error.code).toBe('UNAUTHORIZED');

    const tooFew = await api
      .post(`/api/rooms/${code}/start`)
      .set('authorization', `Bearer ${host.body.token}`)
      .send({})
      .expect(409);
    expect(tooFew.body.error.code).toBe('NOT_ENOUGH_PLAYERS');

    await api.post(`/api/rooms/${code}/join`).send({ name: 'יוסי' }).expect(200);

    const started = await api
      .post(`/api/rooms/${code}/start`)
      .set('authorization', `Bearer ${host.body.token}`)
      .send({})
      .expect(200);
    expect(started.body.state.phase).toBe('guessing');
    expect(started.body.state.round.card).toBeTruthy();
    expect(JSON.stringify(started.body)).not.toContain('misery');
  });

  it('refuses a token issued for a different room', async () => {
    const first = await api.post('/api/rooms').send({ name: 'דנה' }).expect(201);
    const second = await api.post('/api/rooms').send({ name: 'רון' }).expect(201);

    const response = await api
      .post(`/api/rooms/${second.body.roomCode}/start`)
      .set('authorization', `Bearer ${first.body.token}`)
      .send({})
      .expect(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
  });

  it('reconnects with a valid token without consuming a new seat', async () => {
    const host = await api.post('/api/rooms').send({ name: 'דנה' }).expect(201);
    const code = host.body.roomCode as string;

    const resumed = await api
      .post(`/api/rooms/${code}/join`)
      .send({ name: 'דנה', playerId: host.body.playerId, token: host.body.token })
      .expect(200);
    expect(resumed.body.playerId).toBe(host.body.playerId);
    expect(resumed.body.state.players).toHaveLength(1);

    const forged = await api
      .post(`/api/rooms/${code}/join`)
      .send({ name: 'דנה', playerId: host.body.playerId, token: 'v1.aaa.bbb' })
      .expect(401);
    expect(forged.body.error.code).toBe('UNAUTHORIZED');
  });
});

describe('bots', () => {
  it('creates a room pre-seated with bots', async () => {
    const response = await api
      .post('/api/rooms')
      .send({ name: 'דנה', avatar: 'panda', bots: 2 })
      .expect(201);
    expect(response.body.state.players).toHaveLength(3);
    expect(response.body.state.players.filter((p: { isBot: boolean }) => p.isBot)).toHaveLength(2);
    expect(JSON.stringify(response.body.state)).not.toContain('misery');
  });

  it('lets only the host add and remove bots in the lobby', async () => {
    const host = await api
      .post('/api/rooms')
      .send({ name: 'דנה', bots: 1 })
      .expect(201);
    const code = host.body.roomCode as string;
    const guest = await api
      .post(`/api/rooms/${code}/join`)
      .send({ name: 'יוסי' })
      .expect(200);

    const denied = await api
      .post(`/api/rooms/${code}/bots`)
      .set('authorization', `Bearer ${guest.body.token}`)
      .send({ count: 1 })
      .expect(403);
    expect(denied.body.error.code).toBe('FORBIDDEN');

    const added = await api
      .post(`/api/rooms/${code}/bots`)
      .set('authorization', `Bearer ${host.body.token}`)
      .send({ count: 2 })
      .expect(200);
    expect(added.body.state.players).toHaveLength(5);

    const botId = added.body.state.players.find((p: { isBot: boolean }) => p.isBot).id;
    const removed = await api
      .delete(`/api/rooms/${code}/bots/${botId}`)
      .set('authorization', `Bearer ${host.body.token}`)
      .expect(200);
    expect(removed.body.state.players).toHaveLength(4);

    const human = await api
      .delete(`/api/rooms/${code}/bots/${host.body.playerId}`)
      .set('authorization', `Bearer ${host.body.token}`)
      .expect(403);
    expect(human.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects bot management after the game starts', async () => {
    const host = await api
      .post('/api/rooms')
      .send({ name: 'דנה', bots: 1 })
      .expect(201);
    const code = host.body.roomCode as string;
    await api
      .post(`/api/rooms/${code}/start`)
      .set('authorization', `Bearer ${host.body.token}`)
      .send({})
      .expect(200);

    const response = await api
      .post(`/api/rooms/${code}/bots`)
      .set('authorization', `Bearer ${host.body.token}`)
      .send({ count: 1 })
      .expect(409);
    expect(response.body.error.code).toBe('CONFLICT');
  });
});

describe('ai endpoint', () => {
  it('is disabled by default', async () => {
    const response = await api
      .post('/api/ai/cards')
      .set('x-admin-token', 'test-admin-token')
      .send({ count: 2 })
      .expect(503);
    expect(response.body.error.code).toBe('AI_DISABLED');
  });

  it('rejects a wrong admin token', async () => {
    const response = await api
      .post('/api/ai/cards')
      .set('x-admin-token', 'wrong')
      .send({ count: 2 })
      .expect(401);
    expect(response.body.error.code).toBe('UNAUTHORIZED');
  });
});
