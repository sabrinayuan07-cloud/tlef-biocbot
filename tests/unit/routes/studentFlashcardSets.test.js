const { memoryDb } = require('../helpers/memory-db');
const { makeRouteApp, request } = require('../helpers/route-app');
const StudentFlashcardSet = require('../../../src/models/StudentFlashcardSet');
const router = require('../../../src/routes/studentFlashcardSets');

const instructor = { userId: 'i1', role: 'instructor', displayName: 'Dr. Lee' };
const studentA = { userId: 's1', role: 'student', displayName: 'Alice' };
const studentB = { userId: 's2', role: 'student', displayName: 'Bob' };
const app = (options) => makeRouteApp(router, options);

function courseDb(overrides = {}) {
    return memoryDb({
        courses: [{
            courseId: 'C1',
            instructorId: 'i1',
            instructors: ['i1'],
            studentEnrollment: { s1: { enrolled: true }, s2: { enrolled: true } },
            ...overrides
        }]
    });
}

function taCourseDb(permissions) {
    return courseDb({
        tas: ['t1'],
        taPermissions: { t1: permissions },
        taPermissionsMigrated: true
    });
}

async function seedSet(db, overrides = {}) {
    return StudentFlashcardSet.createSet(db, {
        courseId: 'C1',
        authorId: 's1',
        authorName: 'Alice',
        title: 'Midterm 1',
        unitNames: ['Unit 1'],
        isAnonymous: false,
        cards: [{ front: 'Q1', back: 'A1' }],
        ...overrides
    });
}

beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterAll(() => jest.restoreAllMocks());

describe('student-flashcard-sets student routes', () => {
    test('a student can create a set spanning multiple units', async () => {
        const db = courseDb();
        const res = await request(app({ db, user: studentA })).post('/student').send({
            courseId: 'C1',
            title: 'Midterm 1',
            unitNames: ['Unit 1', 'Unit 2'],
            isAnonymous: true,
            cards: [{ front: 'Q1', back: 'A1' }]
        });
        expect(res.status).toBe(200);
        expect(res.body.data.unitNames).toEqual(['Unit 1', 'Unit 2']);
        expect(res.body.data.isAnonymous).toBe(true);
    });

    test('rejects a non-enrolled student', async () => {
        const db = courseDb({ studentEnrollment: { s1: { enrolled: false } } });
        const res = await request(app({ db, user: studentA })).post('/student').send({
            courseId: 'C1', title: 'X', unitNames: ['Unit 1'], cards: [{ front: 'a', back: 'b' }]
        });
        expect(res.status).toBe(403);
    });

    test('class-set list anonymizes the author when isAnonymous, but never for the owner', async () => {
        const db = courseDb();
        await seedSet(db, { isAnonymous: true });

        const asPeer = await request(app({ db, user: studentB })).get('/student?courseId=C1');
        expect(asPeer.status).toBe(200);
        expect(asPeer.body.data[0].authorName).toBe('Anonymous');

        const asOwner = await request(app({ db, user: studentA })).get('/student?courseId=C1');
        expect(asOwner.body.data[0].authorName).toBe('Alice');
    });

    test('a peer only sees visible cards, never reporter identity on their own report', async () => {
        const db = courseDb();
        const set = await seedSet(db, {
            cards: [{ front: 'Q1', back: 'A1' }, { front: 'Q2', back: 'A2' }]
        });
        const cardId = set.cards[0].cardId;
        await StudentFlashcardSet.instructorFlagCard(db, set.setId, cardId, {
            reason: 'incorrect', note: '', flaggedBy: 'i1', flaggedByName: 'Dr. Lee'
        });

        const res = await request(app({ db, user: studentB })).get(`/student/${set.setId}?courseId=C1`);
        expect(res.status).toBe(200);
        expect(res.body.data.cards).toHaveLength(1); // the flagged card is hidden
        expect(res.body.data.cards[0]).not.toHaveProperty('reports');
    });

    test('a student cannot edit or delete a classmate\'s set', async () => {
        const db = courseDb();
        const set = await seedSet(db);

        const editRes = await request(app({ db, user: studentB }))
            .put(`/student/${set.setId}`)
            .send({ courseId: 'C1', title: 'Hijacked' });
        expect(editRes.status).toBe(400);

        const deleteRes = await request(app({ db, user: studentB }))
            .delete(`/student/${set.setId}?courseId=C1`);
        expect(deleteRes.status).toBe(400);
    });

    test('the "Save card" button\'s PUT endpoint actually persists the edited text', async () => {
        const db = courseDb();
        const set = await seedSet(db);
        const cardId = set.cards[0].cardId;

        const saveRes = await request(app({ db, user: studentA }))
            .put(`/student/${set.setId}/cards/${cardId}`)
            .send({ courseId: 'C1', front: 'Edited front', back: 'Edited back' });
        expect(saveRes.status).toBe(200);
        expect(saveRes.body.data.cards[0]).toMatchObject({ front: 'Edited front', back: 'Edited back' });

        // Re-fetch independently of the save response to prove it was actually
        // written to the database, not just echoed back in the response body.
        const refetch = await request(app({ db, user: studentA })).get(`/student/${set.setId}?courseId=C1`);
        expect(refetch.body.data.cards[0]).toMatchObject({ front: 'Edited front', back: 'Edited back' });
    });

    test('reporting a card notifies without hiding it, and the author sees it with no reporter identity', async () => {
        const db = courseDb();
        const set = await seedSet(db);
        const cardId = set.cards[0].cardId;

        const reportRes = await request(app({ db, user: studentB }))
            .post(`/student/${set.setId}/cards/${cardId}/report`)
            .send({ courseId: 'C1', reason: 'confusing', comment: 'Hard to read' });
        expect(reportRes.status).toBe(200);

        const authorView = await request(app({ db, user: studentA })).get(`/student/${set.setId}?courseId=C1`);
        const card = authorView.body.data.cards.find(c => c.cardId === cardId);
        expect(card.reports).toHaveLength(1);
        expect(card.reports[0]).not.toHaveProperty('reporterId');
        expect(card.reports[0]).not.toHaveProperty('reporterName');
    });

    test('a private set never appears to classmates, but the owner still sees it', async () => {
        const db = courseDb();
        const privateSet = await seedSet(db, { title: 'Private draft', isPrivate: true });
        await seedSet(db, { title: 'Public set' });

        const asPeer = await request(app({ db, user: studentB })).get('/student?courseId=C1');
        expect(asPeer.body.data.map(set => set.title)).toEqual(['Public set']);

        const asOwner = await request(app({ db, user: studentA })).get('/student?courseId=C1');
        expect(asOwner.body.data.map(set => set.title).sort()).toEqual(['Private draft', 'Public set']);

        const peerDirectFetch = await request(app({ db, user: studentB })).get(`/student/${privateSet.setId}?courseId=C1`);
        expect(peerDirectFetch.status).toBe(404);
    });

    test('a private set rejects a peer report even with a known cardId', async () => {
        const db = courseDb();
        const privateSet = await seedSet(db, { title: 'Private draft', isPrivate: true });
        const cardId = privateSet.cards[0].cardId;

        const peerReport = await request(app({ db, user: studentB }))
            .post(`/student/${privateSet.setId}/cards/${cardId}/report`)
            .send({ courseId: 'C1', reason: 'incorrect', comment: '' });
        expect(peerReport.status).toBe(404);

        const reloaded = await StudentFlashcardSet.getSetById(db, privateSet.setId);
        expect(reloaded.cards[0].reports || []).toHaveLength(0);
    });

    test('updating a set can mark it private, and isPrivate round-trips through create', async () => {
        const db = courseDb();
        const createRes = await request(app({ db, user: studentA })).post('/student').send({
            courseId: 'C1', title: 'X', unitNames: ['Unit 1'], isPrivate: true, cards: [{ front: 'a', back: 'b' }]
        });
        expect(createRes.body.data.isPrivate).toBe(true);

        const updateRes = await request(app({ db, user: studentA }))
            .put(`/student/${createRes.body.data.setId}`)
            .send({ courseId: 'C1', isPrivate: false });
        expect(updateRes.body.data.isPrivate).toBe(false);
    });

    // -------------------- Mastery tracking (#785) --------------------

    test('a peer can mark mastery on a card they do not own, scoped to themselves', async () => {
        const db = courseDb();
        const set = await seedSet(db);
        const cardId = set.cards[0].cardId;

        const markRes = await request(app({ db, user: studentB }))
            .put(`/student/${set.setId}/cards/${cardId}/mastery`)
            .send({ courseId: 'C1', rating: 'known' });
        expect(markRes.status).toBe(200);
        expect(markRes.body.data).toEqual({ [cardId]: 'known' });

        // The author's own mastery on the same card is untouched - this is
        // peer-B's personal progress, not a property of the shared card.
        const authorMastery = await request(app({ db, user: studentA })).get(`/student/${set.setId}/mastery?courseId=C1`);
        expect(authorMastery.body.data).toEqual({});
    });

    test('any rating other than "known" is rejected outright', async () => {
        const db = courseDb();
        const set = await seedSet(db);
        const cardId = set.cards[0].cardId;

        const res = await request(app({ db, user: studentA }))
            .put(`/student/${set.setId}/cards/${cardId}/mastery`)
            .send({ courseId: 'C1', rating: 'sort-of' });
        expect(res.status).toBe(400);
    });

    test('marking a nonexistent card 404s', async () => {
        const db = courseDb();
        const set = await seedSet(db);

        const res = await request(app({ db, user: studentA }))
            .put(`/student/${set.setId}/cards/not-a-real-card/mastery`)
            .send({ courseId: 'C1', rating: 'known' });
        expect(res.status).toBe(404);
    });

    test('a private set rejects a peer marking mastery, even with a known cardId', async () => {
        const db = courseDb();
        const privateSet = await seedSet(db, { title: 'Private draft', isPrivate: true });
        const cardId = privateSet.cards[0].cardId;

        const markRes = await request(app({ db, user: studentB }))
            .put(`/student/${privateSet.setId}/cards/${cardId}/mastery`)
            .send({ courseId: 'C1', rating: 'known' });
        expect(markRes.status).toBe(404);

        const getRes = await request(app({ db, user: studentB })).get(`/student/${privateSet.setId}/mastery?courseId=C1`);
        expect(getRes.status).toBe(404);
    });

    test('deleting a set also deletes its mastery records', async () => {
        const db = courseDb();
        const set = await seedSet(db);
        const cardId = set.cards[0].cardId;
        await request(app({ db, user: studentA }))
            .put(`/student/${set.setId}/cards/${cardId}/mastery`)
            .send({ courseId: 'C1', rating: 'known' });

        const StudentFlashcardMastery = require('../../../src/models/StudentFlashcardMastery');
        expect(await StudentFlashcardMastery.getMastery(db, 's1', set.setId)).not.toBeNull();

        await request(app({ db, user: studentA })).delete(`/student/${set.setId}?courseId=C1`);
        expect(await StudentFlashcardMastery.getMastery(db, 's1', set.setId)).toBeNull();
    });

    test('editing a card\'s text resets every student\'s mastery on that card only', async () => {
        const StudentFlashcardMastery = require('../../../src/models/StudentFlashcardMastery');
        const db = courseDb();
        const set = await seedSet(db, { cards: [{ front: 'Q1', back: 'A1' }, { front: 'Q2', back: 'A2' }] });
        const [edited, untouched] = set.cards.map(card => card.cardId);
        for (const user of [studentA, studentB]) {
            for (const cardId of [edited, untouched]) {
                await request(app({ db, user })).put(`/student/${set.setId}/cards/${cardId}/mastery`)
                    .send({ courseId: 'C1', rating: 'known' });
            }
        }

        const res = await request(app({ db, user: studentA })).put(`/student/${set.setId}/cards/${edited}`)
            .send({ courseId: 'C1', front: 'Q1 (fixed)', back: 'A1' });
        expect(res.status).toBe(200);

        for (const userId of ['s1', 's2']) {
            const mastery = await StudentFlashcardMastery.getMastery(db, userId, set.setId);
            expect(mastery.cardMastery).toEqual({ [untouched]: 'known' });
        }
    });

    test('saving a card without changing its text keeps mastery', async () => {
        const StudentFlashcardMastery = require('../../../src/models/StudentFlashcardMastery');
        const db = courseDb();
        const set = await seedSet(db);
        const cardId = set.cards[0].cardId;
        await request(app({ db, user: studentB })).put(`/student/${set.setId}/cards/${cardId}/mastery`)
            .send({ courseId: 'C1', rating: 'known' });

        await request(app({ db, user: studentA })).put(`/student/${set.setId}/cards/${cardId}`)
            .send({ courseId: 'C1', front: '  Q1 ', back: 'A1' });

        expect((await StudentFlashcardMastery.getMastery(db, 's2', set.setId)).cardMastery).toEqual({ [cardId]: 'known' });
    });

    test('deleting a card removes it from every student\'s mastery', async () => {
        const StudentFlashcardMastery = require('../../../src/models/StudentFlashcardMastery');
        const db = courseDb();
        const set = await seedSet(db, { cards: [{ front: 'Q1', back: 'A1' }, { front: 'Q2', back: 'A2' }] });
        const [removed, kept] = set.cards.map(card => card.cardId);
        for (const cardId of [removed, kept]) {
            await request(app({ db, user: studentB })).put(`/student/${set.setId}/cards/${cardId}/mastery`)
                .send({ courseId: 'C1', rating: 'learning' });
        }

        const res = await request(app({ db, user: studentA })).delete(`/student/${set.setId}/cards/${removed}?courseId=C1`);
        expect(res.status).toBe(200);
        expect((await StudentFlashcardMastery.getMastery(db, 's2', set.setId)).cardMastery).toEqual({ [kept]: 'learning' });
    });

    test('a non-author cannot edit a card, and nobody\'s mastery is reset', async () => {
        const StudentFlashcardMastery = require('../../../src/models/StudentFlashcardMastery');
        const db = courseDb();
        const set = await seedSet(db);
        const cardId = set.cards[0].cardId;
        await request(app({ db, user: studentB })).put(`/student/${set.setId}/cards/${cardId}/mastery`)
            .send({ courseId: 'C1', rating: 'known' });

        const res = await request(app({ db, user: studentB })).put(`/student/${set.setId}/cards/${cardId}`)
            .send({ courseId: 'C1', front: 'Hijacked', back: 'Hijacked' });
        expect(res.status).not.toBe(200);
        expect((await StudentFlashcardMastery.getMastery(db, 's2', set.setId)).cardMastery).toEqual({ [cardId]: 'known' });
    });

    describe('starred cards (#784)', () => {
        test('a peer can star and unstar a classmate\'s card, scoped to themselves', async () => {
            const db = courseDb();
            const set = await seedSet(db);
            const cardId = set.cards[0].cardId;

            const starRes = await request(app({ db, user: studentB })).put(`/student/${set.setId}/cards/${cardId}/favorite`)
                .send({ courseId: 'C1', favorited: true });
            expect(starRes.status).toBe(200);
            expect(starRes.body.data).toEqual({ cardIds: [cardId] });

            const getRes = await request(app({ db, user: studentB })).get(`/student/${set.setId}/favorites?courseId=C1`);
            expect(getRes.body.data).toEqual({ cardIds: [cardId] });
            // The author's own stars, and the card itself, are untouched.
            const authorRes = await request(app({ db, user: studentA })).get(`/student/${set.setId}/favorites?courseId=C1`);
            expect(authorRes.body.data).toEqual({ cardIds: [] });
            const stored = await StudentFlashcardSet.getSetById(db, set.setId);
            expect(JSON.stringify(stored)).not.toContain('s2');

            const unstarRes = await request(app({ db, user: studentB })).put(`/student/${set.setId}/cards/${cardId}/favorite`)
                .send({ courseId: 'C1', favorited: false });
            expect(unstarRes.body.data).toEqual({ cardIds: [] });
        });

        test('rejects a non-boolean favorited, a missing courseId, and an unknown card', async () => {
            const db = courseDb();
            const set = await seedSet(db);
            const cardId = set.cards[0].cardId;
            const put = (path, body) => request(app({ db, user: studentA })).put(path).send(body);

            expect((await put(`/student/${set.setId}/cards/${cardId}/favorite`, { courseId: 'C1', favorited: 'yes' })).status).toBe(400);
            expect((await put(`/student/${set.setId}/cards/${cardId}/favorite`, { favorited: true })).status).toBe(400);
            expect((await put(`/student/${set.setId}/cards/not-a-card/favorite`, { courseId: 'C1', favorited: true })).status).toBe(404);
            expect((await request(app({ db, user: studentA })).get(`/student/${set.setId}/favorites`)).status).toBe(400);
        });

        test('a private set rejects a peer starring or reading stars', async () => {
            const db = courseDb();
            const privateSet = await seedSet(db, { title: 'Private draft', isPrivate: true });
            const cardId = privateSet.cards[0].cardId;

            expect((await request(app({ db, user: studentB })).put(`/student/${privateSet.setId}/cards/${cardId}/favorite`)
                .send({ courseId: 'C1', favorited: true })).status).toBe(404);
            expect((await request(app({ db, user: studentB })).get(`/student/${privateSet.setId}/favorites?courseId=C1`)).status).toBe(404);
            // ...but the author can star their own private card.
            expect((await request(app({ db, user: studentA })).put(`/student/${privateSet.setId}/cards/${cardId}/favorite`)
                .send({ courseId: 'C1', favorited: true })).status).toBe(200);
        });

        test('a student outside the course cannot star', async () => {
            const db = courseDb();
            const set = await seedSet(db);
            const outsider = { userId: 's9', role: 'student' };
            const res = await request(app({ db, user: outsider })).put(`/student/${set.setId}/cards/${set.cards[0].cardId}/favorite`)
                .send({ courseId: 'C1', favorited: true });
            expect(res.status).toBeGreaterThanOrEqual(400);
        });

        test('deleting a card or the set removes its stars', async () => {
            const StudentFlashcardFavorite = require('../../../src/models/StudentFlashcardFavorite');
            const db = courseDb();
            const set = await seedSet(db, { cards: [{ front: 'Q1', back: 'A1' }, { front: 'Q2', back: 'A2' }] });
            const [removed, kept] = set.cards.map(card => card.cardId);
            for (const cardId of [removed, kept]) {
                await request(app({ db, user: studentB })).put(`/student/${set.setId}/cards/${cardId}/favorite`)
                    .send({ courseId: 'C1', favorited: true });
            }

            await request(app({ db, user: studentA })).delete(`/student/${set.setId}/cards/${removed}?courseId=C1`);
            expect(await StudentFlashcardFavorite.getFavoriteCardIds(db, 's2', set.setId)).toEqual([kept]);

            await request(app({ db, user: studentA })).delete(`/student/${set.setId}?courseId=C1`);
            expect(await StudentFlashcardFavorite.getFavoriteCardIds(db, 's2', set.setId)).toEqual([]);
        });
    });

    test('dragging cards into a new order persists via the reorder endpoint', async () => {
        const db = courseDb();
        const set = await seedSet(db, { cards: [{ front: 'Q1', back: 'A1' }, { front: 'Q2', back: 'A2' }] });
        const [cardA, cardB] = set.cards;

        const res = await request(app({ db, user: studentA }))
            .put(`/student/${set.setId}/cards/reorder`)
            .send({ courseId: 'C1', cardIds: [cardB.cardId, cardA.cardId] });
        expect(res.status).toBe(200);
        expect(res.body.data.cards.map(card => card.cardId)).toEqual([cardB.cardId, cardA.cardId]);

        const badRes = await request(app({ db, user: studentB }))
            .put(`/student/${set.setId}/cards/reorder`)
            .send({ courseId: 'C1', cardIds: [cardA.cardId, cardB.cardId] });
        expect(badRes.status).toBe(400);
    });

    test('notifications/mine surfaces the author\'s own flagged/reported cards', async () => {
        const db = courseDb();
        const set = await seedSet(db);
        const cardId = set.cards[0].cardId;
        await StudentFlashcardSet.instructorFlagCard(db, set.setId, cardId, {
            reason: 'incorrect', note: '', flaggedBy: 'i1', flaggedByName: 'Dr. Lee'
        });

        const res = await request(app({ db, user: studentA })).get('/student/notifications/mine?courseId=C1');
        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.data[0].flag.status).toBe('pending');
    });
});

describe('student-flashcard-sets instructor/TA routes', () => {
    test('rejects a plain student from the instructor view', async () => {
        const db = courseDb();
        await seedSet(db);
        const res = await request(app({ db, user: studentA })).get('/instructor?courseId=C1');
        expect(res.status).toBe(403);
    });

    test('an instructor always sees real author identity, even on an anonymous set', async () => {
        const db = courseDb();
        await seedSet(db, { isAnonymous: true });
        const res = await request(app({ db, user: instructor })).get('/instructor?courseId=C1');
        expect(res.status).toBe(200);
        expect(res.body.data[0].authorName).toBe('Alice');
        expect(res.body.data[0].authorId).toBe('s1');
    });

    test('a private set is invisible to instructor moderation, in the list and by direct id', async () => {
        const db = courseDb();
        const privateSet = await seedSet(db, { title: 'Private draft', isPrivate: true });
        await seedSet(db, { title: 'Public set' });

        const listRes = await request(app({ db, user: instructor })).get('/instructor?courseId=C1');
        expect(listRes.body.data.map(set => set.title)).toEqual(['Public set']);

        const directRes = await request(app({ db, user: instructor })).get(`/instructor/${privateSet.setId}?courseId=C1`);
        expect(directRes.status).toBe(404);
    });

    test('TA access is gated on the flashcardSets permission', async () => {
        const ta = { userId: 't1', role: 'ta', displayName: 'TA Tom' };

        const denied = taCourseDb({ materials: false, questions: false, flags: false, roster: false, transcripts: false, settings: false, flashcardSets: false });
        await seedSet(denied);
        const deniedRes = await request(app({ db: denied, user: ta })).get('/instructor?courseId=C1');
        expect(deniedRes.status).toBe(403);

        const allowed = taCourseDb({ materials: false, questions: false, flags: false, roster: false, transcripts: false, settings: false, flashcardSets: true });
        await seedSet(allowed);
        const allowedRes = await request(app({ db: allowed, user: ta })).get('/instructor?courseId=C1');
        expect(allowedRes.status).toBe(200);
    });

    test('instructor flag hides a card; approve requires a resubmission first', async () => {
        const db = courseDb();
        const set = await seedSet(db);
        const cardId = set.cards[0].cardId;

        const flagRes = await request(app({ db, user: instructor }))
            .post(`/instructor/${set.setId}/cards/${cardId}/flag`)
            .send({ courseId: 'C1', reason: 'incorrect', note: 'Wrong term' });
        expect(flagRes.status).toBe(200);
        expect(flagRes.body.data.cards[0].visible).toBe(false);

        const approveTooSoon = await request(app({ db, user: instructor }))
            .post(`/instructor/${set.setId}/cards/${cardId}/approve`)
            .send({ courseId: 'C1' });
        expect(approveTooSoon.status).toBe(400);

        await StudentFlashcardSet.updateCard(db, set.setId, 's1', cardId, { front: 'Fixed', back: 'Fixed' });

        const approveRes = await request(app({ db, user: instructor }))
            .post(`/instructor/${set.setId}/cards/${cardId}/approve`)
            .send({ courseId: 'C1' });
        expect(approveRes.status).toBe(200);
        expect(approveRes.body.data.cards[0].visible).toBe(true);
    });

    test('instructor view includes peer report counts for read-only oversight', async () => {
        const db = courseDb();
        const set = await seedSet(db);
        const cardId = set.cards[0].cardId;
        await StudentFlashcardSet.addPeerReport(db, set.setId, cardId, {
            reason: 'typo', comment: '', reporterId: 's2', reporterName: 'Bob'
        });

        const res = await request(app({ db, user: instructor })).get(`/instructor/${set.setId}?courseId=C1`);
        expect(res.status).toBe(200);
        expect(res.body.data.cards[0].openReportCount).toBe(1);
        expect(res.body.data.cards[0].reports[0].reporterName).toBe('Bob');
    });
});
