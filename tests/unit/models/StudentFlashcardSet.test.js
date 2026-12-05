const { memoryDb } = require('../helpers/memory-db');
const StudentFlashcardSet = require('../../../src/models/StudentFlashcardSet');

function sampleCards() {
    return [
        { front: 'What is glycolysis?', back: 'The breakdown of glucose into pyruvate.' },
        { front: 'Where does glycolysis occur?', back: 'In the cytoplasm.' }
    ];
}

async function makeSet(db, overrides = {}) {
    return StudentFlashcardSet.createSet(db, {
        courseId: 'C1',
        authorId: 'student-1',
        authorName: 'Alice',
        title: 'Midterm 1',
        unitNames: ['Unit 1', 'Unit 2'],
        isAnonymous: false,
        cards: sampleCards(),
        ...overrides
    });
}

describe('StudentFlashcardSet', () => {
    test('creates a set spanning multiple units', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);

        expect(set.setId).toMatch(/^sfs_/);
        expect(set.unitNames).toEqual(['Unit 1', 'Unit 2']);
        expect(set.cards).toHaveLength(2);
        expect(set.cards[0].visible).toBe(true);
        expect(set.cards[0].flag).toBeNull();
        expect(set.cards[0].reports).toEqual([]);
    });

    test('rejects a set with no units or no cards', async () => {
        const db = memoryDb({});
        await expect(makeSet(db, { unitNames: [] })).rejects.toThrow(/at least one unit/i);
        await expect(makeSet(db, { cards: [] })).rejects.toThrow(/at least one card/i);
    });

    test('only the author can update, delete, or mutate cards', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);

        await expect(StudentFlashcardSet.updateSetMeta(db, set.setId, 'someone-else', { title: 'Hijacked' }))
            .rejects.toThrow(/only the author/i);
        await expect(StudentFlashcardSet.deleteSet(db, set.setId, 'someone-else'))
            .rejects.toThrow(/only the author/i);
        await expect(StudentFlashcardSet.addCard(db, set.setId, 'someone-else', { front: 'x', back: 'y' }))
            .rejects.toThrow(/only the author/i);
    });

    test('instructor flag -> student resubmit -> instructor approve lifecycle', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);
        const cardId = set.cards[0].cardId;

        const flagged = await StudentFlashcardSet.instructorFlagCard(db, set.setId, cardId, {
            reason: 'incorrect',
            note: 'Wrong enzyme name',
            flaggedBy: 'instructor-1',
            flaggedByName: 'Dr. Lee'
        });
        const flaggedCard = flagged.cards.find(card => card.cardId === cardId);
        expect(flaggedCard.visible).toBe(false);
        expect(flaggedCard.flag).toMatchObject({ status: 'pending', reason: 'incorrect' });

        // Approving before a resubmission should fail.
        await expect(StudentFlashcardSet.instructorReapproveCard(db, set.setId, cardId, 'instructor-1'))
            .rejects.toThrow(/resubmitted/i);

        const resubmitted = await StudentFlashcardSet.updateCard(db, set.setId, 'student-1', cardId, {
            front: flaggedCard.front,
            back: 'The breakdown of glucose into pyruvate (corrected enzyme).'
        });
        const resubmittedCard = resubmitted.cards.find(card => card.cardId === cardId);
        expect(resubmittedCard.visible).toBe(false);
        expect(resubmittedCard.flag.status).toBe('resubmitted');

        const approved = await StudentFlashcardSet.instructorReapproveCard(db, set.setId, cardId, 'instructor-1');
        const approvedCard = approved.cards.find(card => card.cardId === cardId);
        expect(approvedCard.visible).toBe(true);
        expect(approvedCard.flag.status).toBe('resolved');
    });

    test('instructor can re-flag a resubmitted card instead of approving it', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);
        const cardId = set.cards[0].cardId;

        await StudentFlashcardSet.instructorFlagCard(db, set.setId, cardId, {
            reason: 'unclear', note: 'first pass', flaggedBy: 'i1', flaggedByName: 'Dr. Lee'
        });
        await StudentFlashcardSet.updateCard(db, set.setId, 'student-1', cardId, { front: 'f', back: 'b' });

        const reflagged = await StudentFlashcardSet.instructorReflagCard(db, set.setId, cardId, {
            reason: 'incorrect', note: 'still wrong', flaggedBy: 'i1', flaggedByName: 'Dr. Lee'
        });
        const card = reflagged.cards.find(c => c.cardId === cardId);
        expect(card.visible).toBe(false);
        expect(card.flag).toMatchObject({ status: 'pending', reason: 'incorrect', note: 'still wrong' });
    });

    test('peer report notifies without hiding the card, and author can dismiss it', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);
        const cardId = set.cards[0].cardId;

        const reported = await StudentFlashcardSet.addPeerReport(db, set.setId, cardId, {
            reason: 'confusing', comment: 'Hard to parse', reporterId: 'student-2', reporterName: 'Bob'
        });
        const reportedCard = reported.cards.find(card => card.cardId === cardId);
        expect(reportedCard.visible).toBe(true); // not hidden by a peer report
        expect(reportedCard.reports).toHaveLength(1);
        expect(reportedCard.reports[0]).toMatchObject({ status: 'open', reporterId: 'student-2' });

        const reportId = reportedCard.reports[0].reportId;
        const dismissed = await StudentFlashcardSet.dismissPeerReport(db, set.setId, 'student-1', cardId, reportId);
        const dismissedCard = dismissed.cards.find(card => card.cardId === cardId);
        expect(dismissedCard.reports[0]).toMatchObject({ status: 'dismissed', resolution: 'dismissed' });
    });

    test('a student cannot report their own card', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);
        const cardId = set.cards[0].cardId;

        await expect(StudentFlashcardSet.addPeerReport(db, set.setId, cardId, {
            reason: 'incorrect', comment: '', reporterId: 'student-1', reporterName: 'Alice'
        })).rejects.toThrow(/cannot report your own/i);
    });

    test('editing a card auto-resolves open peer reports as "edited"', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);
        const cardId = set.cards[0].cardId;

        await StudentFlashcardSet.addPeerReport(db, set.setId, cardId, {
            reason: 'typo', comment: '', reporterId: 'student-2', reporterName: 'Bob'
        });
        const edited = await StudentFlashcardSet.updateCard(db, set.setId, 'student-1', cardId, {
            front: 'Fixed front', back: 'Fixed back'
        });
        const editedCard = edited.cards.find(card => card.cardId === cardId);
        expect(editedCard.reports[0]).toMatchObject({ status: 'resolved', resolution: 'edited' });
    });

    test('hiding a card and deleting a card both work and are author-only', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);
        const cardId = set.cards[0].cardId;

        const hidden = await StudentFlashcardSet.toggleCardHidden(db, set.setId, 'student-1', cardId, true);
        expect(hidden.cards.find(card => card.cardId === cardId).hiddenByAuthor).toBe(true);

        const afterDelete = await StudentFlashcardSet.deleteCard(db, set.setId, 'student-1', set.cards[1].cardId);
        expect(afterDelete.cards).toHaveLength(1);
    });

    test('a set can carry an optional description, set at creation or via an edit', async () => {
        const db = memoryDb({});
        const set = await makeSet(db, { description: 'Covers glycolysis and the TCA cycle' });
        expect(set.description).toBe('Covers glycolysis and the TCA cycle');

        const noDescription = await makeSet(db, { title: 'No description set' });
        expect(noDescription.description).toBe('');

        const updated = await StudentFlashcardSet.updateSetMeta(db, set.setId, 'student-1', { description: 'Updated blurb' });
        expect(updated.description).toBe('Updated blurb');
    });

    test('getCardsAuthoredWithActivity surfaces flagged and reported cards for the author', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);
        const [cardA, cardB] = set.cards;

        await StudentFlashcardSet.instructorFlagCard(db, set.setId, cardA.cardId, {
            reason: 'incorrect', note: '', flaggedBy: 'i1', flaggedByName: 'Dr. Lee'
        });
        await StudentFlashcardSet.addPeerReport(db, set.setId, cardB.cardId, {
            reason: 'typo', comment: '', reporterId: 'student-2', reporterName: 'Bob'
        });

        const activity = await StudentFlashcardSet.getCardsAuthoredWithActivity(db, 'C1', 'student-1');
        expect(activity).toHaveLength(2);
        const flaggedEntry = activity.find(item => item.cardId === cardA.cardId);
        const reportedEntry = activity.find(item => item.cardId === cardB.cardId);
        expect(flaggedEntry.flag.status).toBe('pending');
        expect(reportedEntry.openReportCount).toBe(1);
    });

    test('listOtherStudentsSetsForCourse excludes the viewer\'s own sets', async () => {
        const db = memoryDb({});
        await makeSet(db, { authorId: 'student-1' });
        await makeSet(db, { authorId: 'student-2', title: 'Other set' });

        const forStudent1 = await StudentFlashcardSet.listOtherStudentsSetsForCourse(db, 'C1', 'student-1');
        expect(forStudent1).toHaveLength(1);
        expect(forStudent1[0].authorId).toBe('student-2');
    });

    test('a set is not private by default, and listOtherStudentsSetsForCourse excludes private sets', async () => {
        const db = memoryDb({});
        const publicSet = await makeSet(db, { authorId: 'student-2', title: 'Public set' });
        expect(publicSet.isPrivate).toBe(false);
        await makeSet(db, { authorId: 'student-2', title: 'Private set', isPrivate: true });

        const forViewer = await StudentFlashcardSet.listOtherStudentsSetsForCourse(db, 'C1', 'student-1');
        expect(forViewer).toHaveLength(1);
        expect(forViewer[0].title).toBe('Public set');
    });

    test('updateSetMeta can flip a set to private and back', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);

        const madePrivate = await StudentFlashcardSet.updateSetMeta(db, set.setId, 'student-1', { isPrivate: true });
        expect(madePrivate.isPrivate).toBe(true);

        const madePublic = await StudentFlashcardSet.updateSetMeta(db, set.setId, 'student-1', { isPrivate: false });
        expect(madePublic.isPrivate).toBe(false);
    });

    test('reorderCards persists a new card order and rejects a mismatched list', async () => {
        const db = memoryDb({});
        const set = await makeSet(db);
        const [cardA, cardB] = set.cards;

        const reordered = await StudentFlashcardSet.reorderCards(db, set.setId, 'student-1', [cardB.cardId, cardA.cardId]);
        expect(reordered.cards.map(card => card.cardId)).toEqual([cardB.cardId, cardA.cardId]);

        await expect(StudentFlashcardSet.reorderCards(db, set.setId, 'student-1', [cardA.cardId]))
            .rejects.toThrow(/every card exactly once/i);
        await expect(StudentFlashcardSet.reorderCards(db, set.setId, 'student-1', [cardA.cardId, 'not-a-real-card']))
            .rejects.toThrow(/every card exactly once/i);
        // Right length, but a duplicate id standing in for a missing one -
        // must reject rather than silently dropping cardB from the set.
        await expect(StudentFlashcardSet.reorderCards(db, set.setId, 'student-1', [cardA.cardId, cardA.cardId]))
            .rejects.toThrow(/every card exactly once/i);
        await expect(StudentFlashcardSet.reorderCards(db, set.setId, 'someone-else', [cardA.cardId, cardB.cardId]))
            .rejects.toThrow(/only the author/i);
    });
});
