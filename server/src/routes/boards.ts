import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { boardCards, boardColumns, boardMembers, boards, cardAssignees, users } from '../db/schema.js';
import { requirePermission, requireRole, type AuthUser } from '../lib/auth.js';
import { dateStr, HttpError, uuid } from '../lib/http.js';
import { effectivePermissions } from '../lib/permissions.js';

const COLORS = ['red', 'amber', 'green', 'blue', 'violet'] as const;
const DEFAULT_COLUMNS = ['To do', 'In Arbeit', 'Erledigt'];
const name = z.string().trim().min(1, 'Bitte einen Namen angeben').max(120);

/**
 * Aufgaben-Boards (Trello/Planka-Stil). Wer das Recht „Aufgaben-Boards“ hat (Teamleitung: immer), darf Boards anlegen.
 * Ein Board ist privat (Besitzer + eingeladene Mitarbeiter) oder öffentlich (alle mit dem Recht dürfen es bearbeiten).
 * Besitzer verwalten Name, Sichtbarkeit und Mitarbeiter; alle mit Zugriff bearbeiten Spalten und Karten.
 * Auf fremde, private Boards antwortet die API mit 404 (kein Hinweis auf deren Existenz).
 */
export function boardRoutes(db: Db) {
  const touch = (boardId: string) => db.update(boards).set({ updatedAt: new Date() }).where(eq(boards.id, boardId));

  /** Zugriff auf ein Board: Besitzer, eingeladener Mitarbeiter oder (bei öffentlichen Boards) jeder mit dem Recht */
  async function access(user: AuthUser, boardId: string) {
    const [board] = await db.select().from(boards).where(eq(boards.id, boardId));
    if (!board) throw new HttpError(404, 'Board nicht gefunden');
    const owner = board.ownerId === user.id;
    if (!owner && board.visibility !== 'public') {
      const [m] = await db.select({ u: boardMembers.userId }).from(boardMembers).where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, user.id)));
      if (!m) throw new HttpError(404, 'Board nicht gefunden');
    }
    return { board, owner };
  }
  const assertOwner = (a: { owner: boolean }) => {
    if (!a.owner) throw new HttpError(403, 'Das darf nur der Besitzer des Boards', 'forbidden');
  };

  /** Aktive Personen mit dem Recht „Aufgaben-Boards“ */
  async function allowedPeople() {
    const rows = await db.select({ id: users.id, name: users.name, role: users.role, active: users.active, archived: users.archived, granted: users.permissions }).from(users).orderBy(users.name);
    return rows.filter((u) => u.active && !u.archived && effectivePermissions(u.role, u.granted).includes('boards')).map((u) => ({ id: u.id, name: u.name }));
  }
  /** Wer auf dem Board als Verantwortliche/r in Frage kommt */
  async function peopleOf(board: typeof boards.$inferSelect) {
    const all = await allowedPeople();
    if (board.visibility === 'public') return all;
    const memberIds = new Set((await db.select({ u: boardMembers.userId }).from(boardMembers).where(eq(boardMembers.boardId, board.id))).map((m) => m.u));
    memberIds.add(board.ownerId);
    return all.filter((p) => memberIds.has(p.id));
  }

  const cardsOf = async (boardId: string) => {
    const cards = await db.select().from(boardCards).where(eq(boardCards.boardId, boardId)).orderBy(asc(boardCards.position));
    const ass = cards.length ? await db.select().from(cardAssignees).where(inArray(cardAssignees.cardId, cards.map((c) => c.id))) : [];
    return cards.map((c) => ({ id: c.id, columnId: c.columnId, title: c.title, description: c.description, dueDate: c.dueDate, done: c.done, color: c.color, position: c.position, assigneeIds: ass.filter((a) => a.cardId === c.id).map((a) => a.userId) }));
  };

  /** Verantwortliche müssen Zugriff auf das Board haben – wird VOR dem Speichern geprüft */
  async function checkAssignees(ids: string[], board: typeof boards.$inferSelect) {
    const allowed = new Set((await peopleOf(board)).map((p) => p.id));
    if (ids.some((i) => !allowed.has(i))) throw new HttpError(400, 'Verantwortliche müssen Zugriff auf das Board haben', 'validation');
  }
  async function setAssignees(cardId: string, ids: string[]) {
    await db.delete(cardAssignees).where(eq(cardAssignees.cardId, cardId));
    if (ids.length) await db.insert(cardAssignees).values([...new Set(ids)].map((userId) => ({ cardId, userId })));
  }

  /** Karten einer Spalte; null = „Ohne Zuordnung“ */
  const inColumn = (boardId: string, columnId: string | null) => and(eq(boardCards.boardId, boardId), columnId ? eq(boardCards.columnId, columnId) : isNull(boardCards.columnId));
  const renumber = async (ordered: string[]) => {
    for (const [i, id] of ordered.entries()) await db.update(boardCards).set({ position: i }).where(eq(boardCards.id, id));
  };

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());
    app.addHook('preHandler', requirePermission('boards'));

    /* ---------- Übersicht ---------- */
    app.get('/boards', async (req) => {
      const me = req.user!;
      const memberOf = new Set((await db.select({ b: boardMembers.boardId }).from(boardMembers).where(eq(boardMembers.userId, me.id))).map((m) => m.b));
      const rows = await db.select({ b: boards, ownerName: users.name }).from(boards).innerJoin(users, eq(users.id, boards.ownerId)).orderBy(sql`${boards.updatedAt} desc`);
      const visible = rows.filter((r) => r.b.ownerId === me.id || memberOf.has(r.b.id) || r.b.visibility === 'public');
      const ids = visible.map((r) => r.b.id);
      const cards = ids.length ? await db.select({ boardId: boardCards.boardId, done: boardCards.done }).from(boardCards).where(inArray(boardCards.boardId, ids)) : [];
      const members = ids.length ? await db.select({ boardId: boardMembers.boardId }).from(boardMembers).where(inArray(boardMembers.boardId, ids)) : [];
      return visible.map((r) => ({
        id: r.b.id,
        name: r.b.name,
        description: r.b.description,
        visibility: r.b.visibility,
        ownerId: r.b.ownerId,
        ownerName: r.ownerName,
        role: r.b.ownerId === me.id ? 'owner' : memberOf.has(r.b.id) ? 'member' : 'public',
        cardCount: cards.filter((c) => c.boardId === r.b.id).length,
        openCount: cards.filter((c) => c.boardId === r.b.id && !c.done).length,
        memberCount: members.filter((m) => m.boardId === r.b.id).length,
        updatedAt: r.b.updatedAt,
      }));
    });

    /** Personen, die zu einem Board eingeladen werden können (alle mit dem Recht „Aufgaben-Boards“) */
    app.get('/boards/people', async () => allowedPeople());

    /** Meine Aufgaben: alle offenen Karten, bei denen ich verantwortlich bin – über alle Boards, mit Frist zuerst */
    app.get('/boards/my-tasks', async (req) => {
      const me = req.user!;
      const rows = await db
        .select({ card: boardCards, board: boards, column: boardColumns.name })
        .from(cardAssignees)
        .innerJoin(boardCards, eq(boardCards.id, cardAssignees.cardId))
        .innerJoin(boards, eq(boards.id, boardCards.boardId))
        .leftJoin(boardColumns, eq(boardColumns.id, boardCards.columnId))
        .where(eq(cardAssignees.userId, me.id));
      const memberOf = new Set((await db.select({ b: boardMembers.boardId }).from(boardMembers).where(eq(boardMembers.userId, me.id))).map((m) => m.b));
      return rows
        .filter((r) => !r.card.done && (r.board.ownerId === me.id || memberOf.has(r.board.id) || r.board.visibility === 'public'))
        .map((r) => ({ id: r.card.id, title: r.card.title, dueDate: r.card.dueDate, color: r.card.color, boardId: r.board.id, boardName: r.board.name, columnName: r.column }))
        .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.title.localeCompare(b.title, 'de'));
    });

    /* ---------- Board ---------- */
    app.post('/boards', async (req, reply) => {
      const body = z.object({ name, description: z.string().max(2000).default(''), visibility: z.enum(['private', 'public']).default('private') }).parse(req.body);
      const [b] = await db.insert(boards).values({ ...body, ownerId: req.user!.id }).returning();
      await db.insert(boardColumns).values(DEFAULT_COLUMNS.map((n, i) => ({ boardId: b!.id, name: n, position: i })));
      return reply.code(201).send(b);
    });

    app.get('/boards/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const a = await access(req.user!, id);
      const [owner] = await db.select({ name: users.name }).from(users).where(eq(users.id, a.board.ownerId));
      const members = await db.select({ id: users.id, name: users.name }).from(boardMembers).innerJoin(users, eq(users.id, boardMembers.userId)).where(eq(boardMembers.boardId, id));
      const columns = await db.select().from(boardColumns).where(eq(boardColumns.boardId, id)).orderBy(asc(boardColumns.position));
      return {
        board: { id: a.board.id, name: a.board.name, description: a.board.description, visibility: a.board.visibility, ownerId: a.board.ownerId, ownerName: owner?.name ?? '', canManage: a.owner },
        members,
        people: await peopleOf(a.board),
        columns: columns.map((c) => ({ id: c.id, name: c.name, position: c.position })),
        cards: await cardsOf(id),
      };
    });

    app.patch('/boards/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const a = await access(req.user!, id);
      assertOwner(a);
      const body = z.object({ name: name.optional(), description: z.string().max(2000).optional(), visibility: z.enum(['private', 'public']).optional() }).parse(req.body);
      const [b] = await db.update(boards).set({ ...body, updatedAt: new Date() }).where(eq(boards.id, id)).returning();
      return b;
    });

    app.delete('/boards/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      assertOwner(await access(req.user!, id));
      await db.delete(boards).where(eq(boards.id, id));
      return { ok: true };
    });

    /** Mitarbeiter des Boards (vollständige Liste; nur der Besitzer). Nur Personen mit dem Recht „Aufgaben-Boards“ */
    app.put('/boards/:id/members', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const a = await access(req.user!, id);
      assertOwner(a);
      const { userIds } = z.object({ userIds: z.array(uuid).max(500) }).parse(req.body);
      const allowed = new Set((await allowedPeople()).map((p) => p.id));
      const ids = [...new Set(userIds)].filter((u) => u !== a.board.ownerId);
      if (ids.some((u) => !allowed.has(u))) throw new HttpError(400, 'Nur Personen mit dem Recht „Aufgaben-Boards“ können Mitarbeiter sein', 'validation');
      await db.delete(boardMembers).where(eq(boardMembers.boardId, id));
      if (ids.length) await db.insert(boardMembers).values(ids.map((userId) => ({ boardId: id, userId })));
      // Wer nicht mehr dabei ist (bei privaten Boards), ist auch nicht mehr verantwortlich
      if (a.board.visibility === 'private') {
        const keep = [...ids, a.board.ownerId];
        const cardIds = (await db.select({ id: boardCards.id }).from(boardCards).where(eq(boardCards.boardId, id))).map((c) => c.id);
        if (cardIds.length) await db.delete(cardAssignees).where(and(inArray(cardAssignees.cardId, cardIds), sql`${cardAssignees.userId} not in (${sql.join(keep.map((k) => sql`${k}`), sql`, `)})`));
      }
      await touch(id);
      return { ok: true };
    });

    /* ---------- Spalten ---------- */
    app.post('/boards/:id/columns', async (req, reply) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      await access(req.user!, id);
      const body = z.object({ name }).parse(req.body);
      const [last] = await db.select({ p: sql<number>`coalesce(max(${boardColumns.position}), -1)` }).from(boardColumns).where(eq(boardColumns.boardId, id));
      const [c] = await db.insert(boardColumns).values({ boardId: id, name: body.name, position: (last?.p ?? -1) + 1 }).returning();
      await touch(id);
      return reply.code(201).send({ id: c!.id, name: c!.name, position: c!.position });
    });

    app.put('/boards/:id/columns/order', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      await access(req.user!, id);
      const { ids } = z.object({ ids: z.array(uuid).max(200) }).parse(req.body);
      const existing = new Set((await db.select({ id: boardColumns.id }).from(boardColumns).where(eq(boardColumns.boardId, id))).map((c) => c.id));
      if (ids.length !== existing.size || ids.some((c) => !existing.has(c))) throw new HttpError(400, 'Die Liste muss genau alle Spalten des Boards enthalten', 'validation');
      for (const [i, cid] of ids.entries()) await db.update(boardColumns).set({ position: i }).where(eq(boardColumns.id, cid));
      await touch(id);
      return { ok: true };
    });

    app.patch('/boards/:id/columns/:columnId', async (req) => {
      const { id, columnId } = z.object({ id: uuid, columnId: uuid }).parse(req.params);
      await access(req.user!, id);
      const body = z.object({ name }).parse(req.body);
      const [c] = await db.update(boardColumns).set({ name: body.name }).where(and(eq(boardColumns.id, columnId), eq(boardColumns.boardId, id))).returning();
      if (!c) throw new HttpError(404, 'Spalte nicht gefunden');
      await touch(id);
      return { id: c.id, name: c.name, position: c.position };
    });

    /** Spalte löschen – die Karten darin werden mitgelöscht (die Oberfläche fragt vorher nach) */
    app.delete('/boards/:id/columns/:columnId', async (req) => {
      const { id, columnId } = z.object({ id: uuid, columnId: uuid }).parse(req.params);
      await access(req.user!, id);
      const gone = await db.delete(boardColumns).where(and(eq(boardColumns.id, columnId), eq(boardColumns.boardId, id))).returning({ id: boardColumns.id });
      if (!gone.length) throw new HttpError(404, 'Spalte nicht gefunden');
      await touch(id);
      return { ok: true };
    });

    /* ---------- Karten ---------- */
    const cardBody = z.object({
      title: name,
      description: z.string().max(50_000).default(''),
      dueDate: dateStr.nullish(),
      color: z.enum(COLORS).nullish(),
      assigneeIds: z.array(uuid).max(200).default([]),
    });

    app.post('/boards/:id/cards', async (req, reply) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const a = await access(req.user!, id);
      const body = cardBody.extend({ columnId: uuid.nullish() }).parse(req.body); // ohne columnId: „Ohne Zuordnung“
      const columnId = body.columnId ?? null;
      if (columnId) {
        const [col] = await db.select({ id: boardColumns.id }).from(boardColumns).where(and(eq(boardColumns.id, columnId), eq(boardColumns.boardId, id)));
        if (!col) throw new HttpError(404, 'Spalte nicht gefunden');
      }
      await checkAssignees(body.assigneeIds, a.board);
      const [last] = await db.select({ p: sql<number>`coalesce(max(${boardCards.position}), -1)` }).from(boardCards).where(inColumn(id, columnId));
      const [c] = await db
        .insert(boardCards)
        .values({ boardId: id, columnId, title: body.title, description: body.description, dueDate: body.dueDate ?? null, color: body.color ?? null, position: (last?.p ?? -1) + 1, createdBy: req.user!.id })
        .returning();
      await setAssignees(c!.id, body.assigneeIds);
      await touch(id);
      return reply.code(201).send({ ...c, assigneeIds: [...new Set(body.assigneeIds)] });
    });

    app.patch('/boards/:id/cards/:cardId', async (req) => {
      const { id, cardId } = z.object({ id: uuid, cardId: uuid }).parse(req.params);
      const a = await access(req.user!, id);
      const body = cardBody.partial().extend({ done: z.boolean().optional() }).parse(req.body);
      const { assigneeIds, ...fields } = body;
      if (assigneeIds) await checkAssignees(assigneeIds, a.board);
      const [c] = await db
        .update(boardCards)
        .set({ ...fields, ...(fields.dueDate !== undefined ? { dueDate: fields.dueDate ?? null } : {}), ...(fields.color !== undefined ? { color: fields.color ?? null } : {}), updatedAt: new Date() })
        .where(and(eq(boardCards.id, cardId), eq(boardCards.boardId, id)))
        .returning();
      if (!c) throw new HttpError(404, 'Karte nicht gefunden');
      if (assigneeIds) await setAssignees(cardId, assigneeIds);
      await touch(id);
      const ass = await db.select({ u: cardAssignees.userId }).from(cardAssignees).where(eq(cardAssignees.cardId, cardId));
      return { ...c, assigneeIds: ass.map((x) => x.u) };
    });

    /** Karte verschieben (andere Spalte und/oder Position) */
    app.post('/boards/:id/cards/:cardId/move', async (req) => {
      const { id, cardId } = z.object({ id: uuid, cardId: uuid }).parse(req.params);
      await access(req.user!, id);
      const { columnId, index } = z.object({ columnId: uuid.nullable(), index: z.number().int().min(0) }).parse(req.body); // columnId null = „Ohne Zuordnung“
      const [card] = await db.select().from(boardCards).where(and(eq(boardCards.id, cardId), eq(boardCards.boardId, id)));
      if (!card) throw new HttpError(404, 'Karte nicht gefunden');
      if (columnId) {
        const [col] = await db.select({ id: boardColumns.id }).from(boardColumns).where(and(eq(boardColumns.id, columnId), eq(boardColumns.boardId, id)));
        if (!col) throw new HttpError(404, 'Spalte nicht gefunden');
      }
      const target = (await db.select({ id: boardCards.id }).from(boardCards).where(and(inColumn(id, columnId), ne(boardCards.id, cardId))).orderBy(asc(boardCards.position))).map((x) => x.id);
      target.splice(Math.min(index, target.length), 0, cardId);
      await db.update(boardCards).set({ columnId, updatedAt: new Date() }).where(eq(boardCards.id, cardId));
      await renumber(target);
      if (card.columnId !== columnId) {
        const source = (await db.select({ id: boardCards.id }).from(boardCards).where(inColumn(id, card.columnId)).orderBy(asc(boardCards.position))).map((x) => x.id);
        await renumber(source);
      }
      await touch(id);
      return { ok: true };
    });

    app.delete('/boards/:id/cards/:cardId', async (req) => {
      const { id, cardId } = z.object({ id: uuid, cardId: uuid }).parse(req.params);
      await access(req.user!, id);
      const gone = await db.delete(boardCards).where(and(eq(boardCards.id, cardId), eq(boardCards.boardId, id))).returning({ id: boardCards.id });
      if (!gone.length) throw new HttpError(404, 'Karte nicht gefunden');
      await touch(id);
      return { ok: true };
    });
  };
}
